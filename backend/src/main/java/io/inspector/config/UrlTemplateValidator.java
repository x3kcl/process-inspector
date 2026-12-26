package io.inspector.config;

import io.inspector.config.InspectorProperties.EngineEnvironment;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Checks an operator-supplied link template before it can reach an {@code href} (P-73a). The
 * rendered link opens in the operator's browser, so the scheme and the host must be fixed by the
 * template itself: only the path, query and fragment may carry placeholders.
 *
 * <p>Deliberately not a full URI parse: real APM links carry characters {@link java.net.URI}
 * refuses (Kibana's {@code (query:'…')}), and the browser, not this class, parses the rest. What is
 * pinned is the part that decides where the click goes.
 */
public final class UrlTemplateValidator {

    /** The two per-engine templates, by setting name: the "open logs" and the "open traces" link. */
    public static final String LOGS = "telemetry-url-template";

    public static final String TRACES = "trace-url-template";

    /**
     * The placeholders either template may use (SPEC §4). {@code {instanceId}} is the short form of
     * {@code {processInstanceId}}; {@code {from}} and {@code {to}} are the failure time ± 15 minutes.
     */
    public static final Set<String> TELEMETRY_TOKENS =
            Set.of("processInstanceId", "instanceId", "executionId", "businessKey", "failureTime", "from", "to");

    // scheme "://" authority, then the rest. The authority is a plain host (name, IPv4 or bracketed
    // IPv6) with an optional port: no userinfo, no placeholder, no backslash or percent tricks.
    private static final Pattern URL = Pattern.compile("^([A-Za-z][A-Za-z0-9+.-]*)://([^/?#]*)(.*)$", Pattern.DOTALL);
    private static final Pattern HOST = Pattern.compile("^(?:[A-Za-z0-9.-]+|\\[[0-9A-Fa-f:.]+\\])(?::[0-9]{1,5})?$");
    private static final Pattern TOKEN = Pattern.compile("\\{([A-Za-z][A-Za-z0-9]*)\\}");

    private UrlTemplateValidator() {}

    /**
     * @param what how the message names the setting
     * @throws IllegalArgumentException when the template cannot be a safe link
     */
    public static void validate(String what, String template, Set<String> allowedTokens, boolean httpAllowed) {
        if (template == null || template.isBlank()) {
            return; // no template, no link
        }
        String schemes = httpAllowed ? "an http or https URL" : "an https URL";
        Matcher url = URL.matcher(template);
        if (!url.matches()) {
            throw new IllegalArgumentException(what + " must be " + schemes);
        }
        String scheme = url.group(1).toLowerCase(Locale.ROOT);
        if (!scheme.equals("https") && !(httpAllowed && scheme.equals("http"))) {
            throw new IllegalArgumentException(what + " must be " + schemes);
        }
        if (url.group(2).isEmpty()) {
            throw new IllegalArgumentException(what + " must be " + schemes + " with a host");
        }
        if (!HOST.matcher(url.group(2)).matches()) {
            throw new IllegalArgumentException(
                    what + " must name a fixed host: no credentials and no placeholder before the path");
        }
        Matcher token = TOKEN.matcher(url.group(3));
        while (token.find()) {
            if (!allowedTokens.contains(token.group(1))) {
                throw new IllegalArgumentException(what + " has the unknown placeholder {" + token.group(1)
                        + "}; allowed: " + sorted(allowedTokens));
            }
        }
    }

    /** A per-engine telemetry template: https, and http only outside prod (as the base-URL rule). */
    public static void validateTelemetry(String what, String template, EngineEnvironment environment) {
        validate(what, template, TELEMETRY_TOKENS, environment != EngineEnvironment.PROD);
    }

    /** The boot-time form: the message names the engine, so a bad YAML entry is found at once. */
    public static void forEngine(String engineId, String setting, String template, EngineEnvironment environment) {
        validateTelemetry("engine '" + engineId + "' " + setting, template, environment);
    }

    private static String sorted(Set<String> tokens) {
        return tokens.stream().sorted().map(t -> "{" + t + "}").toList().toString();
    }
}
