package io.inspector.config;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.inspector.config.InspectorProperties.EngineConfig;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.context.properties.source.MapConfigurationPropertySource;

/** P-73b (#976): the trace template follows the same link rules at boot as the log template. */
class TraceUrlTemplateTest {

    private static EngineConfig bind(String environment, String setting, String template) {
        return new Binder(new MapConfigurationPropertySource(Map.of(
                        "engine.id",
                        "orders",
                        "engine.base-url",
                        "http://localhost:1",
                        "engine.environment",
                        environment,
                        "engine." + setting,
                        template)))
                .bind("engine", EngineConfig.class)
                .get();
    }

    @ParameterizedTest
    @CsvSource({"telemetry-url-template", "trace-url-template"})
    void bothTemplatesTakeTheInstanceAndTheTimeWindow(String setting) {
        assertThatCode(() -> bind("prod", setting, "https://apm.example/?q={instanceId}&from={from}&to={to}"))
                .doesNotThrowAnyException();
    }

    @ParameterizedTest
    @CsvSource({
        "test, javascript:alert(1)",
        "prod, http://traces.example/?q={instanceId}",
        "prod, https://{instanceId}.example/",
        "prod, https://traces.example/?q={foo}"
    })
    void anUnsafeTraceTemplateFailsTheBootAndNamesTheEngineAndTheSetting(String environment, String template) {
        assertThatThrownBy(() -> bind(environment, "trace-url-template", template))
                .hasRootCauseInstanceOf(IllegalArgumentException.class)
                .rootCause()
                .hasMessageContaining("engine 'orders' trace-url-template");
    }

    @Test
    void anHttpTraceTemplateIsFineOutsideProd() {
        assertThatCode(() -> bind("dev", "trace-url-template", "http://localhost:16686/search?q={instanceId}"))
                .doesNotThrowAnyException();
    }
}
