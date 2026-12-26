package io.inspector.client;

import static com.github.tomakehurst.wiremock.client.WireMock.absent;
import static com.github.tomakehurst.wiremock.client.WireMock.equalTo;
import static com.github.tomakehurst.wiremock.client.WireMock.get;
import static com.github.tomakehurst.wiremock.client.WireMock.getRequestedFor;
import static com.github.tomakehurst.wiremock.client.WireMock.okJson;
import static com.github.tomakehurst.wiremock.client.WireMock.urlPathEqualTo;
import static com.github.tomakehurst.wiremock.core.WireMockConfiguration.options;
import static org.assertj.core.api.Assertions.assertThat;

import com.github.tomakehurst.wiremock.WireMockServer;
import io.github.resilience4j.bulkhead.BulkheadConfig;
import io.github.resilience4j.bulkhead.BulkheadRegistry;
import io.github.resilience4j.circuitbreaker.CircuitBreakerConfig;
import io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry;
import io.inspector.client.GuardedCaller.CallPriority;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.config.InspectorProperties.Timeouts;
import io.inspector.support.TestEngines;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;
import org.springframework.mock.env.MockEnvironment;

/**
 * Rung 2 (#991): the case-instance list asks the runtime route for running and the history route for
 * ended cases, newest start first, and encodes a filter value that holds URL syntax. The answers are
 * recorded 6.8 and 7.1 pages; what the engines do with the parameters is {@code CaseInstanceListIT}.
 */
class CmmnCaseInstanceListClientTest {

    private static final String RUNTIME = "/cmmn-api/cmmn-runtime/case-instances";
    private static final String HISTORY = "/cmmn-api/cmmn-history/historic-case-instances";

    private WireMockServer wm;
    private CmmnApiClient client;
    private EngineConfig engine;

    @BeforeEach
    void setUp() {
        wm = new WireMockServer(options().dynamicPort());
        wm.start();
        MockEnvironment env = new MockEnvironment();
        env.setProperty("ENGINE_T_PASSWORD", "test");
        client = new CmmnApiClient(new GuardedCaller(
                env,
                CircuitBreakerRegistry.of(Map.of("engine", CircuitBreakerConfig.ofDefaults())),
                BulkheadRegistry.of(Map.of("engine", BulkheadConfig.ofDefaults())),
                new SimpleMeterRegistry(),
                new RecentEngineErrors(Clock.systemUTC())));
        engine = TestEngines.engine(
                "t",
                wm.baseUrl(),
                TestEngines.basicAuth("rest-admin", "ENGINE_T_PASSWORD"),
                new Timeouts(1000, 1000, null));
    }

    @AfterEach
    void tearDown() {
        wm.stop();
    }

    @Test
    void runningCasesComeFromTheRuntimeRouteAndAFilterValueCannotAddAParameter() throws Exception {
        wm.stubFor(
                get(urlPathEqualTo(RUNTIME)).willReturn(okJson(recorded("wire/6.8/cmmn-runtime-case-instances.json"))));

        CaseInstancePage page = client.listCaseInstances(
                engine, CallPriority.INTERACTIVE, false, Map.of("businessKey", "A 1&size=999+{x}"), 40, 20);

        assertThat(page.dataOrEmpty())
                .extracting(CaseInstanceRecord::businessKey, CaseInstanceRecord::state)
                .containsExactly(org.assertj.core.groups.Tuple.tuple("WIRE-474-A", "active"));
        wm.verify(getRequestedFor(urlPathEqualTo(RUNTIME))
                .withQueryParam("businessKey", equalTo("A 1&size=999+{x}"))
                .withQueryParam("start", equalTo("40"))
                .withQueryParam("size", equalTo("20"))
                .withQueryParam("sort", equalTo("startTime"))
                .withQueryParam("order", equalTo("desc"))
                .withQueryParam("finished", absent()));
    }

    @Test
    void endedCasesComeFromTheHistoryRouteWithFinishedTrue() throws Exception {
        wm.stubFor(get(urlPathEqualTo(HISTORY))
                .willReturn(okJson(recorded("wire/7.1/cmmn-historic-case-instances-finished.json"))));

        CaseInstancePage page = client.listCaseInstances(
                engine, CallPriority.INTERACTIVE, true, Map.of("caseDefinitionKey", "claim"), 0, 5);

        assertThat(page.total()).isEqualTo(1);
        wm.verify(getRequestedFor(urlPathEqualTo(HISTORY))
                .withQueryParam("finished", equalTo("true"))
                .withQueryParam("caseDefinitionKey", equalTo("claim"))
                .withQueryParam("sort", equalTo("startTime"))
                .withQueryParam("order", equalTo("desc")));
    }

    private static String recorded(String path) throws Exception {
        return new ClassPathResource(path).getContentAsString(StandardCharsets.UTF_8);
    }
}
