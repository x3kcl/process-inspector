package io.inspector.detail;

import static com.github.tomakehurst.wiremock.client.WireMock.aResponse;
import static com.github.tomakehurst.wiremock.client.WireMock.get;
import static com.github.tomakehurst.wiremock.client.WireMock.okJson;
import static com.github.tomakehurst.wiremock.client.WireMock.post;
import static com.github.tomakehurst.wiremock.client.WireMock.urlPathEqualTo;
import static com.github.tomakehurst.wiremock.client.WireMock.urlPathMatching;
import static com.github.tomakehurst.wiremock.core.WireMockConfiguration.options;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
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
import io.inspector.registry.EngineHealth;
import io.inspector.registry.EngineRegistry;
import io.inspector.registry.EngineRegistryMapper;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.context.properties.source.MapConfigurationPropertySource;
import org.springframework.mock.env.MockEnvironment;

/**
 * P-73b (#976): an engine has a second link template for traces next to the one for logs, and both
 * may carry {@code {instanceId}} and the time window {@code {from}} / {@code {to}}: the failure
 * time minus and plus 15 minutes.
 */
class TraceLinkTest {

    private static final String ENGINE = "orders";
    private static final String INSTANCE = "pi-1";

    private WireMockServer wm;

    @BeforeEach
    void setUp() {
        wm = new WireMockServer(options().dynamicPort());
        wm.start();
        wm.stubFor(get(urlPathEqualTo("/history/historic-process-instances/" + INSTANCE))
                .willReturn(okJson("{\"id\":\"" + INSTANCE + "\",\"startTime\":\"2026-12-01T09:00:00.000Z\"}")));
        wm.stubFor(get(urlPathEqualTo("/runtime/process-instances/" + INSTANCE))
                .willReturn(okJson("{\"id\":\"" + INSTANCE + "\",\"suspended\":false}")));
        wm.stubFor(post(urlPathEqualTo("/query/historic-process-instances"))
                .willReturn(okJson("{\"data\":[],\"total\":0,\"start\":0,\"size\":0}")));
        wm.stubFor(get(urlPathMatching("/management/.*/exception-stacktrace"))
                .willReturn(aResponse().withStatus(404)));
        lane("/management/timer-jobs", "");
        lane("/management/jobs", "");
        lane("/management/deadletter-jobs", "");
    }

    @AfterEach
    void tearDown() {
        wm.stop();
    }

    /* ---------- the tokens ---------- */

    @ParameterizedTest
    @CsvSource({
        "2026-07-06T09:00:00Z,            2026-07-06T08%3A45%3A00Z,     2026-07-06T09%3A15%3A00Z",
        // The engine writes an offset; the window is always UTC.
        "2026-07-06T11:14:45.798+02:00,   2026-07-06T08%3A59%3A45.798Z, 2026-07-06T09%3A29%3A45.798Z",
        "2026-01-01T00:05:00.000+00:00,   2025-12-31T23%3A50%3A00Z,     2026-01-01T00%3A20%3A00Z"
    })
    void theWindowIsTheFailureTimeMinusAndPlus15MinutesInUtc(String failureTime, String from, String to) {
        assertThat(InstanceDetailService.renderTelemetryUrl(
                        "https://traces.example/search?q={instanceId}&from={from}&to={to}",
                        INSTANCE,
                        null,
                        failureTime))
                .isEqualTo("https://traces.example/search?q=pi-1&from=" + from + "&to=" + to);
    }

    @Test
    void withoutAUsableFailureTimeTheWindowIsEmpty() {
        String template = "https://traces.example/?q={instanceId}&from={from}&to={to}";

        assertThat(InstanceDetailService.renderTelemetryUrl(template, INSTANCE, null, null))
                .isEqualTo("https://traces.example/?q=pi-1&from=&to=");
        assertThat(InstanceDetailService.renderTelemetryUrl(template, INSTANCE, null, "yesterday"))
                .isEqualTo("https://traces.example/?q=pi-1&from=&to=");
    }

    /* ---------- YAML entry -> registry row -> engine -> vitals ---------- */

    @Test
    void aFailedInstanceCarriesTheTraceLinkNextToTheLogLink() {
        lane(
                "/management/deadletter-jobs",
                "{\"id\":\"job-7\",\"processInstanceId\":\"" + INSTANCE + "\",\"elementId\":\"calcTask\","
                        + "\"retries\":0,\"exceptionMessage\":\"boom\",\"createTime\":\"2026-12-01T09:01:00.000Z\"}");

        JsonNode vitals = vitals(Map.of(
                "engine.telemetry-url-template", "https://logs.example/?q={processInstanceId}",
                "engine.trace-url-template", "https://traces.example/?q={instanceId}&from={from}&to={to}"));

        assertThat(vitals.path("traceUrl").asText())
                .isEqualTo("https://traces.example/?q=pi-1&from=2026-12-01T08%3A46%3A00Z&to=2026-12-01T09%3A16%3A00Z");
        assertThat(vitals.path("telemetryUrl").asText()).isEqualTo("https://logs.example/?q=pi-1");
    }

    @Test
    void anEngineWithOnlyATraceTemplateHasNoLogLink() {
        JsonNode vitals = vitals(Map.of("engine.trace-url-template", "https://traces.example/?q={instanceId}"));

        assertThat(vitals.path("traceUrl").asText()).isEqualTo("https://traces.example/?q=pi-1");
        assertThat(vitals.has("telemetryUrl")).isFalse();
    }

    private JsonNode vitals(Map<String, String> templates) {
        Map<String, String> yaml = new HashMap<>(templates);
        yaml.put("engine.id", ENGINE);
        yaml.put("engine.name", "Orders");
        yaml.put("engine.base-url", wm.baseUrl());
        yaml.put("engine.environment", "test");
        yaml.put("engine.enabled", "true");
        EngineConfig bound = new Binder(new MapConfigurationPropertySource(yaml))
                .bind("engine", EngineConfig.class)
                .get();
        EngineConfig engine = EngineRegistryMapper.toEngineConfig(
                EngineRegistryMapper.toSeedRow(bound, Instant.parse("2026-12-26T12:00:00Z")));

        GuardedCaller guarded = new GuardedCaller(
                new MockEnvironment(),
                CircuitBreakerRegistry.of(Map.of("engine", CircuitBreakerConfig.ofDefaults())),
                BulkheadRegistry.of(Map.of("engine", BulkheadConfig.ofDefaults())),
                new SimpleMeterRegistry(),
                new RecentEngineErrors(Clock.systemUTC()));
        EngineRegistry registry = mock(EngineRegistry.class);
        when(registry.resolve(ENGINE)).thenReturn(Optional.of(engine));
        when(registry.healthOf(ENGINE)).thenReturn(EngineHealth.unknown());
        InstanceDetailService service = new InstanceDetailService(
                registry,
                new ProcessApiClient(guarded),
                new ExternalJobApiClient(guarded),
                new InspectorProperties(null, null, null, null, List.of()),
                mock(ProtectedInstanceRepository.class));
        return new ObjectMapper().valueToTree(service.vitals(ENGINE, INSTANCE));
    }

    private void lane(String path, String job) {
        wm.stubFor(get(urlPathEqualTo(path))
                .willReturn(okJson("{\"data\":[" + job + "],\"total\":" + (job.isEmpty() ? 0 : 1)
                        + ",\"start\":0,\"size\":" + (job.isEmpty() ? 0 : 1) + "}")));
    }
}
