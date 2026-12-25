package io.inspector.incident.webhook;

import io.inspector.registry.RegistryEgressPolicy;
import java.util.List;
import java.util.Set;
import org.springframework.boot.context.properties.ConfigurationProperties;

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
 * @param stormCapPerMinute how many single events may be sent per minute before the pending
 *     transitions are sent as one digest event instead; 0 turns the digest off
 */
@ConfigurationProperties(prefix = "inspector.incident-webhook")
public record IncidentWebhookProperties(
        String urlRef,
        String secretRef,
        List<String> egressAllowlist,
        Set<Integer> egressPorts,
        String linkBaseUrl,
        int stormCapPerMinute) {

    /** Without a storm cap of its own: the default. */
    public IncidentWebhookProperties(
            String urlRef,
            String secretRef,
            List<String> egressAllowlist,
            Set<Integer> egressPorts,
            String linkBaseUrl) {
        this(urlRef, secretRef, egressAllowlist, egressPorts, linkBaseUrl, 0);
    }

    public IncidentWebhookProperties {
        egressAllowlist = egressAllowlist != null ? List.copyOf(egressAllowlist) : List.of();
        egressPorts = egressPorts != null ? Set.copyOf(egressPorts) : Set.of();
    }

    RegistryEgressPolicy egressPolicy() {
        return RegistryEgressPolicy.of(egressAllowlist, egressPorts);
    }
}
