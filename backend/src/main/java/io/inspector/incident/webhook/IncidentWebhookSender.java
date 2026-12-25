package io.inspector.incident.webhook;

import java.net.URI;
import java.time.Clock;
import java.time.Duration;
import java.util.Optional;
import java.util.function.Supplier;

/** Sends one signed incident event (P-71a). */
public class IncidentWebhookSender {

    /** What became of one event. */
    public enum Outcome {
        SENT,
        FAILED
    }

    IncidentWebhookSender(
            Supplier<Optional<URI>> target, IncidentWebhookSigner signer, Clock clock, Duration readTimeout) {}

    public Outcome send(IncidentWebhookEvent event) {
        return Outcome.FAILED;
    }
}
