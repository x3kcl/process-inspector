package io.inspector.registry;

import static com.github.tomakehurst.wiremock.client.WireMock.aResponse;
import static com.github.tomakehurst.wiremock.client.WireMock.exactly;
import static com.github.tomakehurst.wiremock.client.WireMock.get;
import static com.github.tomakehurst.wiremock.client.WireMock.getRequestedFor;
import static com.github.tomakehurst.wiremock.client.WireMock.okJson;
import static com.github.tomakehurst.wiremock.client.WireMock.urlPathEqualTo;
import static com.github.tomakehurst.wiremock.core.WireMockConfiguration.options;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.github.tomakehurst.wiremock.WireMockServer;
import io.github.resilience4j.bulkhead.BulkheadConfig;
import io.github.resilience4j.bulkhead.BulkheadRegistry;
import io.github.resilience4j.circuitbreaker.CircuitBreakerConfig;
import io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry;
import io.inspector.client.GuardedCaller;
import io.inspector.client.ProcessApiClient;
import io.inspector.client.RecentEngineErrors;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.config.InspectorProperties.Timeouts;
import io.inspector.registry.EngineSystemInfoService.EngineSystemInfo;
import io.inspector.support.TestEngines;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;

/**
 * Rung 2 for #915: Flowable 8.1+ registers {@code /management/tables} only with
 * {@code flowable.rest.table-management.enabled=true}, so a 404 there means "switched off or not
 * offered" and gets its own label. Every other failure keeps the generic one.
 */
class EngineSystemInfoTablesOffTest {

    private WireMockServer wm;
    private EngineSystemInfoService service;

    @BeforeEach
    void setUp() {
        wm = new WireMockServer(options().dynamicPort());
        wm.start();
        MockEnvironment env = new MockEnvironment();
        env.setProperty("ENGINE_T_PASSWORD", "test");
        ProcessApiClient client = new ProcessApiClient(new GuardedCaller(
                env,
                CircuitBreakerRegistry.of(Map.of("engine", CircuitBreakerConfig.ofDefaults())),
                BulkheadRegistry.of(Map.of("engine", BulkheadConfig.ofDefaults())),
                new SimpleMeterRegistry(),
                new RecentEngineErrors(Clock.systemUTC())));
        EngineConfig engine = TestEngines.engine(
                "wire-engine",
                wm.baseUrl(),
                TestEngines.basicAuth("rest-admin", "ENGINE_T_PASSWORD"),
                new Timeouts(2000, 2000, null));
        EngineRegistry registry = mock(EngineRegistry.class);
        when(registry.resolveOrNotFound("wire-engine")).thenReturn(engine);
        service = new EngineSystemInfoService(registry, client, null, null, env);
    }

    @AfterEach
    void tearDown() {
        wm.stop();
    }

    private static String fixture(String major, String name) throws IOException {
        try (InputStream in = EngineSystemInfoTablesOffTest.class.getResourceAsStream("/wire/" + major + "/" + name)) {
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    private void stubEngineAndProperties(String major) throws IOException {
        wm.stubFor(get(urlPathEqualTo("/management/engine")).willReturn(okJson(fixture(major, "engine.json"))));
        wm.stubFor(get(urlPathEqualTo("/management/properties")).willReturn(okJson("{\"schema.version\":\"x\"}")));
    }

    @Test
    void aMissingTablesRouteIsLabelledSwitchedOff() throws IOException {
        stubEngineAndProperties("7.1");
        wm.stubFor(
                get(urlPathEqualTo("/management/tables")).willReturn(aResponse().withStatus(404)));

        EngineSystemInfo info = service.load("wire-engine", true);

        assertThat(info.failures()).containsExactly("tables-disabled");
        assertThat(info.tables()).isEmpty();
        assertThat(info.properties()).isNotEmpty();
        wm.verify(exactly(1), getRequestedFor(urlPathEqualTo("/management/tables")));
    }

    @Test
    void aServerErrorOnTheTablesRouteKeepsTheGenericLabel() throws IOException {
        stubEngineAndProperties("7.1");
        wm.stubFor(
                get(urlPathEqualTo("/management/tables")).willReturn(aResponse().withStatus(500)));

        EngineSystemInfo info = service.load("wire-engine", true);

        assertThat(info.failures()).containsExactly("tables");
        assertThat(info.tables()).isEmpty();
    }
}
