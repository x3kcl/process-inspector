package io.inspector.incident.webhook;

import io.inspector.registry.RegistryEgressPolicy;
import java.util.List;
import java.util.Set;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.ConstructorBinding;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * Binds {@code inspector.incident-webhook} (P-71a). Deploy config only: nothing here is editable
 * at runtime, and nothing here is a secret.
 *
 * @param urlRef name of the env var that holds the webhook URL (never the URL itself)
 * @param secretRef name of the env var that holds the HMAC secret (never the secret itself)
 * @param egressAllowlist host globs and CIDRs the webhook may reach; its own list, the engine
 *     allowlist ({@code inspector.registry.egress-allowlist}) does not count. Empty permits nothing.
 * @param egressPorts allowed ports; empty means any port on an allowlisted host
 * @param linkBaseUrl public base URL of this inspector, for the deep link in the payload; blank
 *     means no link
 * @param stormCapPerMinute how many single opening events (OPEN, REGRESSED, REOPENED, GREW) may be
 *     sent per minute before the pending ones are sent as one digest event instead, and how many
 *     RESOLVED events one cycle sends (always single, never in a digest); 0 turns the digest off
 */
@ConfigurationProperties(prefix = "inspector.incident-webhook")
public record IncidentWebhookProperties(
        String urlRef,
        String secretRef,
        List<String> egressAllowlist,
        Set<Integer> egressPorts,
        String linkBaseUrl,
        @DefaultValue("20") int stormCapPerMinute) {

    /** Without a storm cap of its own: the default. */
    public IncidentWebhookProperties(
            String urlRef,
            String secretRef,
            List<String> egressAllowlist,
            Set<Integer> egressPorts,
            String linkBaseUrl) {
        this(urlRef, secretRef, egressAllowlist, egressPorts, linkBaseUrl, 20);
    }

    @ConstructorBinding
    public IncidentWebhookProperties {
        stormCapPerMinute = Math.max(0, stormCapPerMinute);
        egressAllowlist = egressAllowlist != null ? List.copyOf(egressAllowlist) : List.of();
        egressPorts = egressPorts != null ? Set.copyOf(egressPorts) : Set.of();
    }

    RegistryEgressPolicy egressPolicy() {
        return RegistryEgressPolicy.of(egressAllowlist, egressPorts);
    }
}
