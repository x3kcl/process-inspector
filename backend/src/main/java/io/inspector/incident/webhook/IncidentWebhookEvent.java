package io.inspector.incident.webhook;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.inspector.incident.Incident;
import io.inspector.incident.IncidentEpisode;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * One outbound incident event (P-71a): the whole payload, and a whitelist. It carries the class
 * identity, the sanitized (normalized) message, the state, per-engine totals and a deep link.
 * The raw sample message, the resolve reason, the resolver, the ticket id, process variables and
 * stack traces are never part of it (DATA-CLASSIFICATION.md), and neither are definition keys.
 *
 * <p>{@code dedupKey} is {@code <incidentId>:<episodeId>:<TRANSITION>}, or for growth {@code
 * <incidentId>:ack-<ackId>:GREW}: a receiver that sees the same key twice got a retry of the same
 * event.
 *
 * @param occurredAt ISO-8601 instant: the episode start (OPEN, REGRESSED), the episode end
 *     (RESOLVED), the time the reopen was noticed (REOPENED) or the observation that showed the
 *     growth (GREW)
 */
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

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final TypeReference<Map<String, Map<String, Long>>> COUNTS = new TypeReference<>() {};

    /** What a receiver is told about: the ledger transitions, and growth of an acknowledged group. */
    public enum Transition {
        OPEN,
        REGRESSED,
        RESOLVED,
        /** A human reopened an episode whose RESOLVED event was already sent. */
        REOPENED,
        /** An acknowledged error group grew past its acknowledged count; once per acknowledgement. */
        GREW
    }

    /** {@code <incidentId>:<episodeId>}: every {@code dedupKey} of one episode starts with it. */
    static String episodeKey(IncidentEpisode episode) {
        return episode.getIncidentId() + ":" + episode.getId();
    }

    /** The event of an episode's transition; {@link Transition#GREW} has its own factory. */
    public static IncidentWebhookEvent of(
            Incident incident, IncidentEpisode episode, Transition transition, String linkBaseUrl, Instant now) {
        Instant occurredAt =
                switch (transition) {
                    case OPEN, REGRESSED -> episode.getStartedAt();
                    case RESOLVED -> episode.getEndedAt();
                    case REOPENED -> now;
                    case GREW ->
                        throw new IllegalArgumentException("GREW belongs to an acknowledgement, not to an episode");
                };
        return build(incident, incident.getId() + ":" + episode.getId(), transition, linkBaseUrl, occurredAt);
    }

    /** The one event of an acknowledgement whose group grew past the acknowledged count (P-71c). */
    public static IncidentWebhookEvent grew(Incident incident, long ackId, String linkBaseUrl) {
        return build(
                incident, incident.getId() + ":ack-" + ackId, Transition.GREW, linkBaseUrl, incident.getLastSeen());
    }

    private static IncidentWebhookEvent build(
            Incident incident, String subject, Transition transition, String linkBaseUrl, Instant occurredAt) {
        Map<String, Long> counts = new TreeMap<>();
        try {
            JSON.readValue(incident.getCountsByEngine(), COUNTS)
                    .forEach((engine, byDefinition) -> counts.put(
                            engine,
                            byDefinition.values().stream()
                                    .mapToLong(Long::longValue)
                                    .sum()));
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("counts_by_engine of incident " + incident.getId() + " is not readable");
        }
        String link = linkBaseUrl == null || linkBaseUrl.isBlank()
                ? null
                : linkBaseUrl.strip().replaceAll("/+$", "") + "/incidents/" + incident.getId();
        return new IncidentWebhookEvent(
                subject + ":" + transition,
                transition,
                incident.getState().name(),
                incident.getSignatureHash(),
                incident.getExceptionClass(),
                incident.getNormalizedMessage(),
                incident.getLastTotal(),
                counts,
                List.copyOf(counts.keySet()),
                link,
                occurredAt.toString());
    }

    /** The exact bytes that are signed and sent. */
    public byte[] toJson() {
        try {
            return JSON.writeValueAsBytes(this);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("incident webhook event " + dedupKey + " is not serializable", e);
        }
    }
}
