package io.inspector.incident.webhook;

import io.inspector.config.InspectorProperties.EngineEnvironment;
import io.inspector.registry.RegistryEgressPolicy;
import io.inspector.registry.RegistryUrlValidator;
import java.net.URI;
import java.util.Optional;
import java.util.function.UnaryOperator;

/** Resolves and guards the incident webhook target (P-71a). */
public class IncidentWebhookConfig {

    /** The SSRF guard seam: {@code RegistryPinRegistry::validate} in production. */
    @FunctionalInterface
    interface UrlGuard {
        RegistryUrlValidator.Result validate(String url, EngineEnvironment environment, RegistryEgressPolicy policy);
    }

    IncidentWebhookConfig(IncidentWebhookProperties properties, UnaryOperator<String> env, UrlGuard guard) {}

    public boolean isEnabled() {
        return false;
    }

    public Optional<URI> target() {
        return Optional.empty();
    }

    public IncidentWebhookSigner signer() {
        return null;
    }

    public String linkBaseUrl() {
        return null;
    }
}
