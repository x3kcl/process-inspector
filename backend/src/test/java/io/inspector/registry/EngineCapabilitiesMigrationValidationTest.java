package io.inspector.registry;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/**
 * Rung 1 (#968): the {@code migrationValidation} cliff. {@code POST
 * /runtime/process-instances/{id}/validate-migration} exists from Flowable 8.0.0; on 7.2.0 the
 * engine answers 500 "No endpoint" (measured in {@code MigrationValidateWireIT}), so the flag must
 * be false for everything below 8.0 and the call is never sent there.
 */
class EngineCapabilitiesMigrationValidationTest {

    @ParameterizedTest(name = "{0} -> {1}")
    @CsvSource({
        "8.0.0, true",
        "8.0.0.1, true",
        "8.1.0, true",
        "9.0.0, true",
        "7.2.0, false",
        "7.99.0, false",
        "7.1.0, false",
        "6.8.0, false",
        "6.3.1, false",
    })
    void theCliffIsExactlyAt80(String version, boolean expected) {
        assertThat(EngineCapabilities.fromVersion(version, true).migrationValidation())
                .isEqualTo(expected);
    }

    @Test
    void anUnknownVersionHasNoValidator() {
        assertThat(EngineCapabilities.fromVersion(null, true).migrationValidation())
                .isFalse();
        assertThat(EngineCapabilities.fromVersion("eight", true).migrationValidation())
                .isFalse();
        assertThat(EngineCapabilities.none().migrationValidation()).isFalse();
    }

    @Test
    void theProbedFlagCopiesKeepIt() {
        EngineCapabilities v80 = EngineCapabilities.fromVersion("8.0.0", true);

        assertThat(v80.withIdm(true).migrationValidation()).isTrue();
        assertThat(v80.withDmnHistory(true).migrationValidation()).isTrue();
        assertThat(v80.withIdm(true).withDmnHistory(true).migration()).isTrue();
    }
}
