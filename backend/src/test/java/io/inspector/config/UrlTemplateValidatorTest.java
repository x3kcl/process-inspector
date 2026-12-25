package io.inspector.config;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.inspector.config.InspectorProperties.EngineEnvironment;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** P-73a: a link template is a safe https URL with known placeholders, or it is refused. */
class UrlTemplateValidatorTest {

    private static final String WHAT = "engine 'orders' telemetry-url-template";
    private static final Set<String> TOKENS = UrlTemplateValidator.TELEMETRY_TOKENS;

    private static void validate(String template) {
        UrlTemplateValidator.validate(WHAT, template, TOKENS, false);
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "https://logs.example/discover?pi={processInstanceId}&bk={businessKey}&t={failureTime}",
                "https://kibana/app/discover#/?_a=(query:'{processInstanceId}')",
                "https://logs.example:8443/x/{executionId}",
                "HTTPS://logs.example/static-dashboard",
                "https://[2001:db8::1]/logs?pi={processInstanceId}"
            })
    void acceptsAnHttpsTemplateWithKnownTokens(String template) {
        assertThatCode(() -> validate(template)).doesNotThrowAnyException();
    }

    @ParameterizedTest
    @ValueSource(strings = {"", "   "})
    void blankMeansNoLinkAndPasses(String template) {
        assertThatCode(() -> validate(template)).doesNotThrowAnyException();
    }

    @Test
    void nullMeansNoLinkAndPasses() {
        assertThatCode(() -> validate(null)).doesNotThrowAnyException();
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "javascript:alert('{processInstanceId}')",
                "JavaScript:alert(1)//https://logs.example/",
                "data:text/html,<script>alert(1)</script>",
                "http://logs.example/?pi={processInstanceId}",
                "ftp://logs.example/{processInstanceId}",
                "//logs.example/{processInstanceId}",
                "/logs?pi={processInstanceId}",
                " https://logs.example/",
                "https:/logs.example/",
                "https://"
            })
    void rejectsEverythingThatIsNotAnHttpsUrlAndNamesTheSetting(String template) {
        assertThatThrownBy(() -> validate(template))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("https")
                .hasMessageContaining(WHAT);
    }

    @Test
    void httpPassesOnlyWhereTheCallerAllowsIt() {
        String template = "http://logs.dev.example/?pi={processInstanceId}";

        assertThatCode(() -> UrlTemplateValidator.validate(WHAT, template, TOKENS, true))
                .doesNotThrowAnyException();
        assertThatThrownBy(() -> UrlTemplateValidator.validate(WHAT, "javascript:alert(1)", TOKENS, true))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("http");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "https://logs.example/?pi={foo}",
                "https://logs.example/?pi={processinstanceid}",
                "https://logs.example/?t={ticketId}"
            })
    void rejectsAnUnknownToken(String template) {
        assertThatThrownBy(() -> validate(template))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("unknown placeholder")
                .hasMessageContaining(WHAT);
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "https://{businessKey}/logs",
                "https://logs.{businessKey}.example/x",
                "https://logs.example:{executionId}/x"
            })
    void rejectsATokenInTheHostPart(String template) {
        assertThatThrownBy(() -> validate(template))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("host");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "https://user:" + "secret@logs.example/?pi={processInstanceId}",
                "https://token@logs.example/",
                "https://logs.example\\@evil.example/",
                "https://logs.example%2f@evil.example/"
            })
    void rejectsCredentialsAndHostTricks(String template) {
        assertThatThrownBy(() -> validate(template))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("host");
    }

    @Test
    void aTelemetryTemplateMayUseHttpOutsideProdOnly() {
        String template = "http://logs.internal/?pi={processInstanceId}";

        assertThatCode(() -> UrlTemplateValidator.validateTelemetry(WHAT, template, EngineEnvironment.DEV))
                .doesNotThrowAnyException();
        assertThatCode(() -> UrlTemplateValidator.validateTelemetry(WHAT, template, EngineEnvironment.TEST))
                .doesNotThrowAnyException();
        assertThatThrownBy(() -> UrlTemplateValidator.validateTelemetry(WHAT, template, EngineEnvironment.PROD))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("https");
        assertThatThrownBy(() ->
                        UrlTemplateValidator.validateTelemetry(WHAT, "javascript:alert(1)", EngineEnvironment.DEV))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void anEngineConfigWithABadTemplateFailsAtConstructionWithTheEngineId() {
        assertThatThrownBy(() -> io.inspector.support.TestEngines.builder("orders", "http://localhost:1")
                        .telemetryUrlTemplate("javascript:alert(1)")
                        .build())
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("orders")
                .hasMessageContaining("telemetry-url-template");
    }
}
