package io.inspector.registry;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;

import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.config.InspectorProperties.EngineEnvironment;
import io.inspector.support.TestEngines;
import java.time.Instant;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * P-73a: a registry row saved before the template rule existed must not take the fleet down. The
 * engine still loads; only its telemetry link is dropped until an admin fixes the template.
 */
class EngineRegistryMapperTemplateTest {

    private static EngineRegistryRow storedRow(String template) {
        EngineRegistryRow row = EngineRegistryMapper.toSeedRow(
                TestEngines.builder("orders-prod", "https://host/flowable-rest/service")
                        .environment(EngineEnvironment.PROD)
                        .build(),
                Instant.parse("2026-12-25T12:00:00Z"));
        row.setTelemetryUrlTemplate(template);
        return row;
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "javascript:alert('{processInstanceId}')",
                "http://logs.example/?pi={processInstanceId}",
                "https://logs.example/?pi={foo}"
            })
    void aStoredRowWithAnUnsafeTemplateStillLoadsWithoutTheLink(String template) {
        EngineRegistryRow row = storedRow(template);

        assertThatCode(() -> EngineRegistryMapper.toEngineConfig(row)).doesNotThrowAnyException();
        EngineConfig config = EngineRegistryMapper.toEngineConfig(row);
        assertThat(config.id()).isEqualTo("orders-prod");
        assertThat(config.enabled()).isTrue();
        assertThat(config.telemetryUrlTemplate()).isNull();
    }

    @Test
    void anUnsafeTraceTemplateDropsOnlyTheTraceLink() {
        EngineRegistryRow row = storedRow("https://logs.example/?pi={instanceId}");
        row.setTraceUrlTemplate("http://traces.example/?pi={instanceId}"); // a PROD row: https only

        EngineConfig config = EngineRegistryMapper.toEngineConfig(row);

        assertThat(config.traceUrlTemplate()).isNull();
        assertThat(config.telemetryUrlTemplate()).isEqualTo("https://logs.example/?pi={instanceId}");
    }

    @Test
    void aStoredRowWithAGoodTemplateKeepsIt() {
        EngineConfig config =
                EngineRegistryMapper.toEngineConfig(storedRow("https://logs.example/?pi={processInstanceId}"));

        assertThat(config.telemetryUrlTemplate()).isEqualTo("https://logs.example/?pi={processInstanceId}");
    }
}
