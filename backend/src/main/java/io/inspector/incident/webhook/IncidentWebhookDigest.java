package io.inspector.incident.webhook;

import io.inspector.incident.webhook.IncidentWebhookEvent.Transition;
import java.time.Instant;
import java.util.List;
import java.util.Map;

/**
 * One storm digest (P-71b): sent instead of single events when more transitions are pending than
 * {@code inspector.incident-webhook.storm-cap-per-minute} allows. The whole payload, and a
 * whitelist: counts and incident ids only, no message, no exception class, no engine id.
 */
public record IncidentWebhookDigest(
        String dedupKey,
        String transition,
        long total,
        Map<Transition, Long> counts,
        long incidentCount,
        List<Long> incidentIds,
        String link,
        String occurredAt) {

    /**
     * @param counts transitions in this digest, per kind
     * @param incidentIds the incident of every transition, in send order (repeats allowed)
     */
    public static IncidentWebhookDigest of(
            Map<Transition, Long> counts, List<Long> incidentIds, String linkBaseUrl, Instant now) {
        return new IncidentWebhookDigest(null, null, 0, Map.of(), 0, List.of(), null, null); // stub
    }

    /** The exact bytes that are signed and sent. */
    public byte[] toJson() {
        return new byte[] {'{', '}'}; // stub
    }
}
