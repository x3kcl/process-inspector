package io.inspector.incident.webhook;

import io.inspector.incident.Incident;
import io.inspector.incident.IncidentEpisode;
import java.time.Instant;
import java.util.List;
import java.util.Map;

/** One outbound incident event (P-71a). */
public record IncidentWebhookEvent(
        String dedupKey,
        Transition transition,
        String state,
        String signatureHash,
        String exceptionClass,
        String message,
        long total,
        Map<String, Long> countsByEngine,
        List<String> engineIds,
        String link,
        String occurredAt) {

    /** The ledger transitions a receiver is told about. */
    public enum Transition {
        OPEN,
        REGRESSED,
        RESOLVED,
        REOPENED
    }

    public static IncidentWebhookEvent of(
            Incident incident, IncidentEpisode episode, Transition transition, String linkBaseUrl, Instant now) {
        return new IncidentWebhookEvent(null, transition, null, null, null, null, 0, Map.of(), List.of(), null, null);
    }

    public byte[] toJson() {
        return new byte[] {'{', '}'};
    }
}
