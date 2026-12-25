package io.inspector.detail;

import static com.github.tomakehurst.wiremock.client.WireMock.aResponse;
import static com.github.tomakehurst.wiremock.client.WireMock.equalTo;
import static com.github.tomakehurst.wiremock.client.WireMock.get;
import static com.github.tomakehurst.wiremock.client.WireMock.getRequestedFor;
import static com.github.tomakehurst.wiremock.client.WireMock.okJson;
import static com.github.tomakehurst.wiremock.client.WireMock.post;
import static com.github.tomakehurst.wiremock.client.WireMock.urlPathEqualTo;
import static com.github.tomakehurst.wiremock.client.WireMock.urlPathMatching;
import static com.github.tomakehurst.wiremock.core.WireMockConfiguration.options;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.github.tomakehurst.wiremock.WireMockServer;
import io.github.resilience4j.bulkhead.BulkheadConfig;
import io.github.resilience4j.bulkhead.BulkheadRegistry;
import io.github.resilience4j.circuitbreaker.CircuitBreakerConfig;
import io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry;
import io.inspector.audit.ProtectedInstanceRepository;
import io.inspector.client.ExternalJobApiClient;
import io.inspector.client.GuardedCaller;
import io.inspector.client.ProcessApiClient;
import io.inspector.client.RecentEngineErrors;
import io.inspector.config.InspectorProperties;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.dto.InstanceDetail;
import io.inspector.registry.EngineHealth;
import io.inspector.registry.EngineRegistry;
import io.inspector.support.TestEngines;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;

/**
 * Rung 2 (unit-test-patterns): the why-stuck strip names the root cause (#960). A real
 * {@link ProcessApiClient} against WireMock, so the test counts the engine reads: one
 * stacktrace read for the one evidence job of a stuck instance, none for a healthy one, and a
 * failing read never fails the vitals.
 */
class WhyStuckRootCauseTest {

    private static final String ENGINE = "e";
    private static final String INSTANCE = "pi-1";
    private static final String STACKTRACE_PATHS = "/management/.*/exception-stacktrace";
    private static final String TRACE = String.join(
            "\n",
            "org.flowable.common.engine.api.FlowableException: Error while evaluating expression: ${amount % divisor}",
            "\tat org.flowable.engine.impl.el.JuelExpression.getValue(JuelExpression.java:60)",
            "Caused by: org.flowable.common.engine.impl.javax.el.ELException: evaluation failed",
            "\t... 73 more",
            "Caused by: java.lang.ArithmeticException: / by zero",
            "\tat java.base/java.math.BigDecimal.remainder(BigDecimal.java:2001)",
            "");

    private WireMockServer wm;
    private InstanceDetailService service;

    @BeforeEach
    void setUp() {
        wm = new WireMockServer(options().dynamicPort());
        wm.start();
        CircuitBreakerRegistry breakers = CircuitBreakerRegistry.of(Map.of(
                "engine",
                CircuitBreakerConfig.custom()
                        .slidingWindowSize(10)
                        .minimumNumberOfCalls(10)
                        .build()));
        BulkheadRegistry bulkheads = BulkheadRegistry.of(Map.of(
                "engine",
                BulkheadConfig.custom()
                        .maxConcurrentCalls(8)
                        .maxWaitDuration(Duration.ofSeconds(5))
                        .build()));
        GuardedCaller guarded = new GuardedCaller(
                new MockEnvironment(),
                breakers,
                bulkheads,
                new SimpleMeterRegistry(),
                new RecentEngineErrors(Clock.systemUTC()));
        EngineConfig engine = TestEngines.engine(ENGINE, wm.baseUrl());
        EngineRegistry registry = mock(EngineRegistry.class);
        when(registry.resolve(ENGINE)).thenReturn(Optional.of(engine));
        when(registry.healthOf(ENGINE)).thenReturn(EngineHealth.unknown());
        service = new InstanceDetailService(
                registry,
                new ProcessApiClient(guarded),
                new ExternalJobApiClient(guarded),
                new InspectorProperties(null, null, null, null, List.of()),
                mock(ProtectedInstanceRepository.class));

        wm.stubFor(get(urlPathEqualTo("/history/historic-process-instances/" + INSTANCE))
                .willReturn(okJson("{\"id\":\"" + INSTANCE + "\",\"startTime\":\"2026-12-01T09:00:00.000Z\"}")));
        wm.stubFor(get(urlPathEqualTo("/runtime/process-instances/" + INSTANCE))
                .willReturn(okJson("{\"id\":\"" + INSTANCE + "\",\"suspended\":false}")));
        wm.stubFor(post(urlPathEqualTo("/query/historic-process-instances"))
                .willReturn(okJson("{\"data\":[],\"total\":0,\"start\":0,\"size\":0}")));
        lane("/management/timer-jobs", "");
        lane("/management/jobs", "");
    }

    @AfterEach
    void tearDown() {
        wm.stop();
    }

    @Test
    void aDeadLetteredInstanceNamesTheRootCauseFromOneStacktraceRead() {
        oneDeadLetterJob();
        wm.stubFor(get(urlPathEqualTo("/management/deadletter-jobs/job-7/exception-stacktrace"))
                .willReturn(aResponse()
                        .withStatus(200)
                        .withHeader("Content-Type", "application/octet-stream")
                        .withBody(TRACE)));

        InstanceDetail vitals = service.vitals(ENGINE, INSTANCE);

        assertThat(vitals.whyStuck().exceptionFirstLine())
                .isEqualTo("Error while evaluating expression: ${amount % divisor}");
        assertThat(vitals.whyStuck().exceptionClass()).isEqualTo("ArithmeticException");
        assertThat(vitals.whyStuck().rootCause()).isEqualTo("java.lang.ArithmeticException: / by zero");
        wm.verify(1, getRequestedFor(urlPathMatching(STACKTRACE_PATHS)));
        wm.verify(1, getRequestedFor(urlPathEqualTo("/management/deadletter-jobs/job-7/exception-stacktrace")));
    }

    @Test
    void aJobThatIsGoneLeavesBothFieldsNullAndTheVitalsStillAnswer() {
        oneDeadLetterJob();
        wm.stubFor(get(urlPathMatching(STACKTRACE_PATHS)).willReturn(aResponse().withStatus(404)));

        InstanceDetail vitals = service.vitals(ENGINE, INSTANCE);

        assertThat(vitals.whyStuck().exceptionClass()).isNull();
        assertThat(vitals.whyStuck().rootCause()).isNull();
        assertThat(vitals.whyStuck().deadLetterJobs()).isEqualTo(1);
        wm.verify(1, getRequestedFor(urlPathMatching(STACKTRACE_PATHS)));
    }

    @Test
    void anEngineErrorOnTheStacktraceReadLeavesBothFieldsNullAndTheVitalsStillAnswer() {
        oneDeadLetterJob();
        wm.stubFor(get(urlPathMatching(STACKTRACE_PATHS)).willReturn(aResponse().withStatus(500)));

        InstanceDetail vitals = service.vitals(ENGINE, INSTANCE);

        assertThat(vitals.whyStuck().exceptionClass()).isNull();
        assertThat(vitals.whyStuck().rootCause()).isNull();
        assertThat(vitals.whyStuck().failingActivityId()).isEqualTo("calcTask");
        wm.verify(1, getRequestedFor(urlPathMatching(STACKTRACE_PATHS)));
    }

    @Test
    void aRetryingTimerJobIsReadFromTheTimerLane() {
        lane("/management/deadletter-jobs", "");
        lane(
                "/management/timer-jobs",
                "{\"id\":\"job-3\",\"processInstanceId\":\"" + INSTANCE + "\",\"elementId\":\"calcTask\","
                        + "\"retries\":2,\"exceptionMessage\":\"boom\",\"createTime\":\"2026-12-01T09:01:00.000Z\"}");
        wm.stubFor(get(urlPathEqualTo("/management/timer-jobs/job-3/exception-stacktrace"))
                .willReturn(aResponse().withStatus(200).withBody("java.net.UnknownHostException: billing.internal\n")));

        InstanceDetail vitals = service.vitals(ENGINE, INSTANCE);

        assertThat(vitals.whyStuck().exceptionClass()).isEqualTo("UnknownHostException");
        assertThat(vitals.whyStuck().rootCause()).isEqualTo("java.net.UnknownHostException: billing.internal");
        wm.verify(1, getRequestedFor(urlPathMatching(STACKTRACE_PATHS)));
    }

    @Test
    void aHealthyInstanceCostsNoStacktraceRead() {
        lane("/management/deadletter-jobs", "");

        InstanceDetail vitals = service.vitals(ENGINE, INSTANCE);

        assertThat(vitals.whyStuck()).isNull();
        wm.verify(0, getRequestedFor(urlPathMatching(STACKTRACE_PATHS)));
    }

    private void oneDeadLetterJob() {
        lane(
                "/management/deadletter-jobs",
                "{\"id\":\"job-7\",\"processInstanceId\":\"" + INSTANCE + "\",\"elementId\":\"calcTask\","
                        + "\"retries\":0,\"exceptionMessage\":\"Error while evaluating expression: ${amount % divisor}\","
                        + "\"createTime\":\"2026-12-01T09:01:00.000Z\"}");
    }

    /** One job lane of the instance: {@code rows} is the comma-separated JSON rows, empty for none. */
    private void lane(String path, String rows) {
        int total = rows.isEmpty() ? 0 : 1;
        wm.stubFor(get(urlPathEqualTo(path))
                .withQueryParam("processInstanceId", equalTo(INSTANCE))
                .willReturn(okJson(
                        "{\"data\":[" + rows + "],\"total\":" + total + ",\"start\":0,\"size\":" + total + "}")));
    }
}
