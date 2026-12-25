package io.inspector.incident.webhook;

import io.inspector.config.InspectorProperties.EngineEnvironment;
import io.inspector.registry.RegistryEgressPolicy;
import io.inspector.registry.RegistryPinRegistry;
import io.inspector.registry.RegistryUrlValidator;
import io.inspector.registry.RegistryUrlValidator.Pinned;
import io.inspector.registry.RegistryUrlValidator.Rail;
import io.inspector.registry.RegistryUrlValidator.Rejected;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Optional;
import java.util.function.UnaryOperator;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;

/**
 * Resolves and guards the incident webhook target (P-71a). Read once at boot, not editable at
 * runtime, no endpoint.
 *
 * <p>The URL and the HMAC secret are ENV REFS (iron rule): config names the env vars, the values
 * are read from the environment and never logged, never put in an exception and never returned
 * by any API. Only the ref names appear in logs.
 *
 * <p>The URL passes the SSRF guard ({@link RegistryUrlValidator}, through the pinning
 * {@link RegistryPinRegistry}) with the webhook's OWN allowlist and the prod rules: https only and
 * the strict internal-address denylist with no dev escape. A URL the guard rejects fails boot
 * (a host that merely does not resolve yet does not). {@link #target()} runs the guard again
 * before every send and re-pins the address, so a name that later resolves inside is not dialled.
 */
@Component
public class IncidentWebhookConfig {

    private static final Logger log = LoggerFactory.getLogger(IncidentWebhookConfig.class);

    /** The SSRF guard seam: {@code RegistryPinRegistry::validate} in production. */
    @FunctionalInterface
    interface UrlGuard {
        RegistryUrlValidator.Result validate(String url, EngineEnvironment environment, RegistryEgressPolicy policy);
    }

    private final String urlRef;
    private final String url; // null = disabled
    private final IncidentWebhookSigner signer; // null = disabled
    private final RegistryEgressPolicy policy;
    private final UrlGuard guard;
    private final String linkBaseUrl;

    @Autowired
    public IncidentWebhookConfig(
            IncidentWebhookProperties properties, Environment environment, RegistryPinRegistry pins) {
        this(properties, environment::getProperty, pins::validate);
    }

    IncidentWebhookConfig(IncidentWebhookProperties properties, UnaryOperator<String> env, UrlGuard guard) {
        this.urlRef = blankToNull(properties.urlRef());
        this.policy = properties.egressPolicy();
        this.guard = guard;
        this.linkBaseUrl = properties.linkBaseUrl();
        String secretRef = blankToNull(properties.secretRef());

        String resolvedUrl = null;
        String secret = null;
        if (urlRef == null && secretRef == null) {
            log.debug("Incident webhook not configured.");
        } else if (urlRef == null || secretRef == null) {
            log.warn(
                    "INCIDENT_WEBHOOK_DISABLED: inspector.incident-webhook needs both url-ref and secret-ref; {} is"
                            + " not set.",
                    urlRef == null ? "url-ref" : "secret-ref");
        } else {
            resolvedUrl = blankToNull(env.apply(urlRef));
            secret = blankToNull(env.apply(secretRef));
            if (resolvedUrl == null || secret == null) {
                log.warn(
                        "INCIDENT_WEBHOOK_DISABLED: env var {} is empty; no incident events are sent.",
                        resolvedUrl == null ? urlRef : secretRef);
                resolvedUrl = null;
            }
        }
        this.url = resolvedUrl;
        this.signer = url != null ? new IncidentWebhookSigner(secret.getBytes(StandardCharsets.UTF_8)) : null;

        if (url != null) {
            if (guard.validate(url, EngineEnvironment.PROD, policy) instanceof Rejected rejected) {
                if (rejected.rail() != Rail.UNRESOLVABLE) {
                    throw new IllegalStateException("Incident webhook URL from env var " + urlRef
                            + " is rejected by the egress guard (" + rejected.rail()
                            + "). It must be https, without credentials, on a public address, and its host must"
                            + " be in inspector.incident-webhook.egress-allowlist.");
                }
                log.warn(
                        "Incident webhook host from env var {} does not resolve yet; checked again at send time.",
                        urlRef);
            }
            log.info("Incident webhook enabled (url env ref {}, secret env ref {}).", urlRef, secretRef);
        }
    }

    /** True when both env refs resolved; the target is still re-checked before every send. */
    public boolean isEnabled() {
        return url != null;
    }

    /**
     * The URI to post to, after a fresh pass through the guard (which re-pins the address). Empty
     * when the hook is disabled or the guard rejects the URL now.
     */
    public Optional<URI> target() {
        if (url == null) {
            return Optional.empty();
        }
        return switch (guard.validate(url, EngineEnvironment.PROD, policy)) {
            case Pinned pinned -> {
                String query = URI.create(url.strip()).getRawQuery();
                yield Optional.of(URI.create(pinned.canonicalBaseUrl() + (query != null ? "?" + query : "")));
            }
            case Rejected rejected -> {
                log.warn(
                        "INCIDENT_WEBHOOK_TARGET_REJECTED: URL from env var {} fails the egress guard ({}).",
                        urlRef,
                        rejected.rail());
                yield Optional.empty();
            }
        };
    }

    /** Null when disabled. */
    public IncidentWebhookSigner signer() {
        return signer;
    }

    /** Public base URL of this inspector for the payload's deep link; may be blank. */
    public String linkBaseUrl() {
        return linkBaseUrl;
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value;
    }
}
