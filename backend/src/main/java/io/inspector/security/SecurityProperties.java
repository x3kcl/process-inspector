package io.inspector.security;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Security knobs (SPEC §2, R-SAFE-12). The group→scope mapping deliberately lives in a
 * separately MOUNTED file, not application.yml: adding an engineer to a scope
 * mid-incident is a file edit applied within {@code reloadTtlS}, no pipeline, no restart.
 *
 * @param devPassword Password of the built-in users of the non-OIDC sign-in. For development and
 *     demos only.
 * @param scopeMappingFile Path of the mounted YAML file that maps identity-provider groups to
 *     scopes. Blank: no group grant resolves.
 * @param reloadTtlS Seconds after which the mapping file is read again. A value above 60 counts
 *     as 60.
 * @param groupsClaim Token claim that lists the groups of the user.
 * @param registryAdminGroup Group whose members may register and edit engines.
 * @param scopeReadsEnforced true limits search and triage results to the engines and tenants the
 *     grants of the user cover. The oidc profile sets it to true.
 * @param alertWebhookUrlRef Name of the environment variable that holds the URL of the security-
 *     alert webhook, never the URL itself. Unset: alerts go to the log only.
 * @param metricsGroup Group whose members may read the metrics. Blank: no group grants it.
 */
@ConfigurationProperties(prefix = "inspector.security")
public record SecurityProperties(
        /* Dev-profile in-memory login password — dev/test convenience only, env-overridable. */
        String devPassword,
        /* Mounted group→scope mapping file (YAML). Blank = no OIDC group grants resolve. */
        String scopeMappingFile,
        /* Mapping re-read TTL, spec-capped at 60s. */
        Integer reloadTtlS,
        /* IdP claim carrying the user's groups. */
        String groupsClaim,
        /* OIDC group that confers the fleet REGISTRY_ADMIN grant (v2 Registry CRUD, R-SAFE-13). */
        String registryAdminGroup,
        /*
         * Enforce per-engine/tenant scope on SEARCH/TRIAGE reads (S2, R-SAFE-17). Default off:
         * on the dev (`!oidc`) ladder every session is global-scoped so this is a no-op, and a
         * single-team deploy may want the fleet-wide overview. Set true under `oidc` (done in
         * application-oidc.yml) so a per-engine VIEWER cannot read another engine/tenant's rows
         * by naming it in the request. Reads intersect the caller's grants via
         * {@link ScopeGrant#overlaps} at VIEWER floor; mutations were already scoped.
         */
        Boolean scopeReadsEnforced,
        /*
         * ENV-VAR NAME (never the value — iron rule) of the security-alert webhook URL (S3). When set
         * and resolvable, {@code SecurityAlertChannel} POSTs every alert there in addition to the
         * always-on log marker; blank/unresolvable ⇒ log-only, and under the {@code oidc} profile that
         * absence is a BOOT WARNING (a prod deploy that pages nobody on an ACCESS_ADMIN change or a
         * break-glass login should be a loud config gap, not silent). E.g. INSPECTOR_ALERT_WEBHOOK_URL.
         */
        String alertWebhookUrlRef,
        /* OIDC group that confers the fleet METRICS grant (#772). Blank = no group confers it. */
        String metricsGroup) {

    public String devPasswordOrDefault() {
        return devPassword != null && !devPassword.isBlank() ? devPassword : "dev";
    }

    public int reloadTtlSOrDefault() {
        int ttl = reloadTtlS != null ? reloadTtlS : 60;
        return Math.min(ttl, 60); // R-SAFE-12: applied within a minute, never longer
    }

    public String groupsClaimOrDefault() {
        return groupsClaim != null && !groupsClaim.isBlank() ? groupsClaim : "groups";
    }

    /** OIDC group name conferring REGISTRY_ADMIN; default {@code registry-admin}. */
    public String registryAdminGroupOrDefault() {
        return registryAdminGroup != null && !registryAdminGroup.isBlank() ? registryAdminGroup : "registry-admin";
    }

    /** OIDC group name conferring METRICS, or null when unset (no default: #772). */
    public String metricsGroupOrNull() {
        return metricsGroup != null && !metricsGroup.isBlank() ? metricsGroup : null;
    }

    /** Whether search/triage reads are scope-filtered (S2, R-SAFE-17); default off (see field doc). */
    public boolean scopeReadsEnforcedOrDefault() {
        return Boolean.TRUE.equals(scopeReadsEnforced);
    }

    /** The configured alert-webhook env-ref, or null when unset (S3). */
    public String alertWebhookUrlRefOrNull() {
        return alertWebhookUrlRef != null && !alertWebhookUrlRef.isBlank() ? alertWebhookUrlRef : null;
    }
}
