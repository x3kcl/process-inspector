package io.inspector.config;

import static org.assertj.core.api.Assertions.assertThat;

import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.config.InspectorProperties.EngineEnvironment;
import java.io.IOException;
import java.util.Map;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.env.SystemEnvironmentPropertySource;
import org.springframework.core.io.ClassPathResource;

/**
 * #984: one engine of the shipped registry is tagged prod, so the stricter confirmations can be seen
 * on the dev stack and the demo. A deployment whose engine B is not production says so by env.
 */
class ProdTaggedEngineBindingTest {

    private static Map<String, EngineEnvironment> environments(Map<String, Object> env) throws IOException {
        StandardEnvironment environment = new StandardEnvironment();
        environment.getPropertySources().remove(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME);
        environment.getPropertySources().remove(StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME);
        new YamlPropertySourceLoader()
                .load("application", new ClassPathResource("application.yml"))
                .forEach(environment.getPropertySources()::addLast);
        environment.getPropertySources().addFirst(new SystemEnvironmentPropertySource("env", env));
        return Binder.get(environment).bind("inspector", InspectorProperties.class).get().engines().stream()
                .collect(Collectors.toMap(EngineConfig::id, EngineConfig::environment));
    }

    @Test
    void engineBIsProdAndTheOthersStayDev() throws IOException {
        assertThat(environments(Map.of()))
                .isEqualTo(Map.of(
                        "engine-a", EngineEnvironment.DEV,
                        "engine-b", EngineEnvironment.PROD,
                        "engine-7", EngineEnvironment.DEV));
    }

    @Test
    void aDeploymentCanTagEngineBItself() throws IOException {
        assertThat(environments(Map.of("INSPECTOR_ENGINE_B_ENVIRONMENT", "test")))
                .containsEntry("engine-b", EngineEnvironment.TEST);
    }
}
