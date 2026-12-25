package io.inspector.config;

import io.inspector.config.InspectorProperties.EngineEnvironment;
import java.util.Set;

/** Stub (P-73a): accepts everything yet. */
public final class UrlTemplateValidator {

    /** The placeholders a telemetry link template may use (SPEC §4). */
    public static final Set<String> TELEMETRY_TOKENS =
            Set.of("processInstanceId", "executionId", "businessKey", "failureTime");

    private UrlTemplateValidator() {}

    /**
     * @param what how the message names the setting
     * @throws IllegalArgumentException when the template cannot be a safe link
     */
    public static void validate(String what, String template, Set<String> allowedTokens, boolean httpAllowed) {}

    /** A per-engine telemetry template: https, and http only outside prod. */
    public static void validateTelemetry(String what, String template, EngineEnvironment environment) {}
}
