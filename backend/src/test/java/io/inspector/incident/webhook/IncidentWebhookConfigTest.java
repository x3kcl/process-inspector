package io.inspector.incident.webhook;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import io.inspector.incident.webhook.IncidentWebhookConfig.UrlGuard;
import io.inspector.registry.HostResolver;
import io.inspector.registry.RegistryUrlValidator;
import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;

/**
 * Rung 1 (unit-test-patterns): the incident webhook's boot and send-time guard, with a stub
 * resolver as in {@code RegistryUrlValidatorTest}. URL and secret come from env refs only; the
 * URL passes the SSRF guard with the webhook's own allowlist under the prod rules (https, strict
 * denylist); a rejection names the ref and the rail, never the value.
 */
class IncidentWebhookConfigTest {

    private static final String URL_REF = "PI_HOOK_URL";
    private static final String SECRET_REF = "PI_HOOK_SECRET";
    private static final String SECRET = "s3cr3t-value-never-logged";
    private static final String GOOD_URL = "https://hooks.example.com/topic/pi?auth=tk_private";

    private final Map<String, List<String>> dns = new HashMap<>(Map.of(
            "hooks.example.com", List.of("93.184.216.34"),
            "engine.corp.example.com", List.of("93.184.216.40"),
            "inside.example.com", List.of("10.0.0.5")));
    private int resolutions;
    private final HostResolver resolver = host -> {
        resolutions++;
        List<String> ips = dns.get(host);
        if (ips == null) {
            throw new UnknownHostException(host);
        }
        return ips.stream().map(IncidentWebhookConfigTest::ip).toList();
    };
    private final UrlGuard guard = new RegistryUrlValidator(resolver)::validate;
    private final Map<String, String> env = new HashMap<>();

    private ListAppender<ILoggingEvent> logs;
    private Logger logger;

    @BeforeEach
    void captureLogs() {
        logs = new ListAppender<>();
        logs.start();
        logger = (Logger) LoggerFactory.getLogger(IncidentWebhookConfig.class);
        logger.addAppender(logs);
    }

    @AfterEach
    void releaseLogs() {
        logger.detachAppender(logs);
    }

    private static InetAddress ip(String literal) {
        try {
            return InetAddress.getByName(literal);
        } catch (UnknownHostException e) {
            throw new IllegalStateException(e);
        }
    }

    private static IncidentWebhookProperties properties(String urlRef, String secretRef, String... allowlist) {
        return new IncidentWebhookProperties(
                urlRef, secretRef, List.of(allowlist), Set.of(), "https://inspector.example.com");
    }

    private IncidentWebhookConfig config(IncidentWebhookProperties properties) {
        return new IncidentWebhookConfig(properties, env::get, guard);
    }

    private IncidentWebhookConfig configFor(String url, String... allowlist) {
        env.put(URL_REF, url);
        env.put(SECRET_REF, SECRET);
        return config(properties(URL_REF, SECRET_REF, allowlist));
    }

    private String allLogText() {
        return logs.list.stream().map(ILoggingEvent::getFormattedMessage).reduce("", (a, b) -> a + "\n" + b);
    }

    /* ---------- accepted ---------- */

    @Test
    void anAllowlistedHttpsUrlEnablesTheHookAndKeepsPathAndQuery() {
        IncidentWebhookConfig config = configFor(GOOD_URL, "hooks.example.com");

        assertThat(config.isEnabled()).isTrue();
        assertThat(config.target()).contains(URI.create("https://hooks.example.com:443/topic/pi?auth=tk_private"));
        assertThat(config.linkBaseUrl()).isEqualTo("https://inspector.example.com");
        byte[] body = "{}".getBytes(StandardCharsets.UTF_8);
        assertThat(config.signer().signature("1", body))
                .isEqualTo(new IncidentWebhookSigner(SECRET.getBytes(StandardCharsets.UTF_8)).signature("1", body));
    }

    @Test
    void bootLogsTheRefNamesButNeverTheUrlOrTheSecret() {
        configFor(GOOD_URL, "hooks.example.com");

        assertThat(allLogText())
                .contains(URL_REF)
                .doesNotContain("hooks.example.com")
                .doesNotContain("tk_private")
                .doesNotContain(SECRET);
    }

    /* ---------- disabled ---------- */

    @Test
    void unsetRefsDisableTheHookWithoutTouchingDnsOrWarning() {
        IncidentWebhookConfig config = config(properties(null, " "));

        assertThat(config.isEnabled()).isFalse();
        assertThat(config.target()).isEmpty();
        assertThat(resolutions).isZero();
        assertThat(logs.list).noneMatch(e -> e.getLevel().isGreaterOrEqual(Level.WARN));
    }

    @Test
    void oneRefWithoutTheOtherDisablesTheHookAndWarns() {
        env.put(URL_REF, GOOD_URL);

        IncidentWebhookConfig config = config(properties(URL_REF, null, "hooks.example.com"));

        assertThat(config.isEnabled()).isFalse();
        assertThat(config.target()).isEmpty();
        assertThat(logs.list)
                .anyMatch(e ->
                        e.getLevel() == Level.WARN && e.getFormattedMessage().contains("secret-ref"));
    }

    @Test
    void aRefWhoseEnvVarIsEmptyDisablesTheHookAndWarnsWithTheRefName() {
        env.put(URL_REF, GOOD_URL);
        env.put(SECRET_REF, "  ");

        IncidentWebhookConfig config = config(properties(URL_REF, SECRET_REF, "hooks.example.com"));

        assertThat(config.isEnabled()).isFalse();
        assertThat(config.target()).isEmpty();
        assertThat(logs.list)
                .anyMatch(e ->
                        e.getLevel() == Level.WARN && e.getFormattedMessage().contains(SECRET_REF));
        assertThat(allLogText()).doesNotContain("hooks.example.com");
    }

    /* ---------- boot failures: the ref and the rail, never the value ---------- */

    @Test
    void plainHttpFailsBoot() {
        assertThatThrownBy(() -> configFor("http://hooks.example.com/topic/pi", "hooks.example.com"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining(URL_REF)
                .hasMessageContaining("SCHEME")
                .hasMessageNotContaining("hooks.example.com");
    }

    @Test
    void aHostOutsideTheWebhookAllowlistFailsBoot() {
        assertThatThrownBy(() -> configFor("https://engine.corp.example.com/hook", "hooks.example.com"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining(URL_REF)
                .hasMessageContaining("EGRESS_ALLOWLIST")
                .hasMessageNotContaining("engine.corp.example.com");
    }

    @Test
    void anEmptyWebhookAllowlistPermitsNothingWhateverTheEngineAllowlistSays() {
        // The engine allowlist is not an input of this class at all: only the webhook's own list counts.
        assertThatThrownBy(() -> configFor(GOOD_URL))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("EGRESS_ALLOWLIST");
    }

    @Test
    void theMetadataAddressFailsBootEvenInsideAnAllowlistedCidr() {
        assertThatThrownBy(() -> configFor("https://169.254.169.254/latest", "169.254.0.0/16"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining(URL_REF)
                .hasMessageContaining("ADDRESS_DENYLIST")
                .hasMessageNotContaining("169.254");
    }

    @Test
    void anAllowlistedNameThatResolvesInsideFailsBoot() {
        assertThatThrownBy(() -> configFor("https://inside.example.com/hook", "inside.example.com"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("ADDRESS_DENYLIST");
    }

    @Test
    void embeddedCredentialsFailBootWithoutEchoingThem() {
        assertThatThrownBy(() -> configFor("https://bob" + ":hunter2@hooks.example.com/hook", "hooks.example.com"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining(URL_REF)
                .hasMessageContaining("CREDENTIALS_IN_URL")
                .hasMessageNotContaining("hunter2")
                .hasMessageNotContaining("bob");
    }

    @Test
    void aPortOutsideEgressPortsFailsBoot() {
        env.put(URL_REF, "https://hooks.example.com:8443/hook");
        env.put(SECRET_REF, SECRET);
        var properties =
                new IncidentWebhookProperties(URL_REF, SECRET_REF, List.of("hooks.example.com"), Set.of(443), null);

        assertThatThrownBy(() -> config(properties))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("PORT");
    }

    /* ---------- send-time re-check ---------- */

    @Test
    void theTargetIsReValidatedOnEveryCall() {
        IncidentWebhookConfig config = configFor(GOOD_URL, "hooks.example.com");
        int afterBoot = resolutions;

        config.target();
        config.target();

        assertThat(resolutions).isEqualTo(afterBoot + 2);
    }

    @Test
    void aNameThatLaterResolvesInsideYieldsNoTargetAndAWarningWithoutTheUrl() {
        IncidentWebhookConfig config = configFor(GOOD_URL, "hooks.example.com");
        dns.put("hooks.example.com", List.of("10.0.0.5")); // DNS rebinding after boot

        assertThat(config.isEnabled()).isTrue();
        assertThat(config.target()).isEmpty();
        assertThat(logs.list)
                .anyMatch(e -> e.getLevel() == Level.WARN
                        && e.getFormattedMessage().contains("ADDRESS_DENYLIST")
                        && e.getFormattedMessage().contains(URL_REF));
        assertThat(allLogText()).doesNotContain("hooks.example.com").doesNotContain("tk_private");
    }

    @Test
    void aNameThatDoesNotResolveAtBootKeepsTheHookEnabledAndIsRetriedAtSendTime() {
        dns.remove("hooks.example.com");
        IncidentWebhookConfig config = configFor(GOOD_URL, "hooks.example.com");

        assertThat(config.isEnabled()).isTrue();
        assertThat(config.target()).isEmpty();

        dns.put("hooks.example.com", List.of("93.184.216.34"));
        assertThat(config.target()).isPresent();
    }
}
