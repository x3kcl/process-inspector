package io.inspector.security;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Transport / header / session posture (IDP-SECURITY.md §8, R-OPS-16). Kept in its own record
 * under {@code inspector.security.http} so the dev/basic {@link SecurityProperties} call sites
 * are untouched. Everything is config-bounded so nothing bricks: CSP <b>enforces</b> by default,
 * also when the key is absent (a deploy sets {@code csp-report-only: true} to re-observe against
 * its bundle), and HSTS is <b>opt-in, off by default</b> so the app never double-emits
 * {@code Strict-Transport-Security} alongside the proxy's deliberately-weak {@code stsSeconds}.
 *
 * @param csp Content-Security-Policy value. Blank uses the built-in policy, which fits the
 *     bundled UI.
 * @param cspReportOnly true sends the policy as Content-Security-Policy-Report-Only instead of
 *     enforcing it.
 * @param permissionsPolicy Permissions-Policy value. Blank uses the built-in policy, which denies
 *     geolocation, camera, microphone, USB, payment and motion sensors.
 * @param hstsEnabled true makes the application send Strict-Transport-Security. Leave it off when
 *     the reverse proxy sends the header.
 * @param hstsMaxAgeS max-age of Strict-Transport-Security in seconds. Used only when hsts-enabled
 *     is true.
 * @param sessionAbsoluteCapHours Hours after which a session ends, whatever its activity. Zero or
 *     less uses the default. The idle timeout is server.servlet.session.timeout.
 */
@ConfigurationProperties(prefix = "inspector.security.http")
public record HttpHardeningProperties(
        /* Content-Security-Policy directives; a bpmn-js/AG-Grid/CodeMirror-safe default is used if blank. */
        String csp,
        /* CSP as report-only (Content-Security-Policy-Report-Only) vs enforced. Default (absent): enforced. */
        Boolean cspReportOnly,
        /* Permissions-Policy header value; a deny-all-sensors default is used if blank. */
        String permissionsPolicy,
        /* HSTS opt-in (the proxy owns HSTS by default — never double-emit). Default off. */
        boolean hstsEnabled,
        /* HSTS max-age seconds when enabled. */
        Long hstsMaxAgeS,
        /* Absolute session cap in hours (R-SAFE-07): a session is killed this long after creation
         * regardless of activity. Idle cap is server.servlet.session.timeout. Default 24h. */
        Integer sessionAbsoluteCapHours) {

    /**
     * The policy {@code frontend/nginx.conf} sends with the SPA document (#974; a test compares the
     * two). Scripts load from {@code 'self'} only: neither the bundle nor a page the BFF renders
     * itself needs an inline script or {@code eval}. Styles keep {@code 'unsafe-inline'} because
     * AG Grid, bpmn-js and CodeMirror inject style elements and the break-glass page has a style
     * block. It must never touch {@code .bjs-powered-by} (R-GOV-05).
     */
    public static final String DEFAULT_CSP = "default-src 'self'; "
            + "script-src 'self'; "
            + "style-src 'self' 'unsafe-inline'; "
            + "img-src 'self' data:; font-src 'self' data:; connect-src 'self'; "
            + "worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

    public static final String DEFAULT_PERMISSIONS_POLICY =
            "geolocation=(), camera=(), microphone=(), usb=(), payment=(), magnetometer=(), gyroscope=()";

    public String cspOrDefault() {
        return csp != null && !csp.isBlank() ? csp : DEFAULT_CSP;
    }

    public boolean cspReportOnlyOrDefault() {
        return cspReportOnly != null && cspReportOnly; // enforced unless report-only is asked for
    }

    public String permissionsPolicyOrDefault() {
        return permissionsPolicy != null && !permissionsPolicy.isBlank()
                ? permissionsPolicy
                : DEFAULT_PERMISSIONS_POLICY;
    }

    public long hstsMaxAgeSOrDefault() {
        return hstsMaxAgeS != null ? hstsMaxAgeS : 31536000L; // 1y, only emitted when hstsEnabled
    }

    public int sessionAbsoluteCapHoursOrDefault() {
        return sessionAbsoluteCapHours != null && sessionAbsoluteCapHours > 0 ? sessionAbsoluteCapHours : 24;
    }
}
