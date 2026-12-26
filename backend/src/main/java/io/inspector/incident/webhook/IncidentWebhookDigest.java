package io.inspector.incident.webhook;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.inspector.incident.webhook.IncidentWebhookEvent.Transition;
import java.time.Instant;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;

/**
 * One storm digest (P-71b): sent instead of single events when more transitions are pending than
 * {@code inspector.incident-webhook.storm-cap-per-minute} allows. The whole payload, and a
 * whitelist: counts and incident ids only, no message, no exception class, no engine id.
 *
 * @param dedupKey {@code digest:<occurredAt>}
 * @param transition always {@code DIGEST}
 * @param total transitions in this digest
 * @param counts the same, per transition (every transition is present, 0 included)
 * @param incidentCount distinct incidents in this digest
 * @param incidentIds the first {@value #MAX_INCIDENT_IDS} of them, in send order
 * @param link the incident list, or null without a link base URL
 * @param occurredAt ISO-8601 instant the digest was built
 */
public record IncidentWebhookDigest(
        String dedupKey,
        String transition,
        long total,
        Map<Transition, Long> counts,
        long incidentCount,
        List<Long> incidentIds,
        List<String> episodeKeys,
        long episodeKeysOmitted,
        String link,
        String occurredAt) {

    /** The value of {@code transition}: how a receiver tells a digest from a single event. */
    static final String KIND = "DIGEST";

    static final int MAX_INCIDENT_IDS = 10;
    static final int MAX_EPISODE_KEYS = 100;

    private static final ObjectMapper JSON = new ObjectMapper();

    /**
     * @param counts transitions in this digest, per kind
     * @param incidentIds the incident of every transition, in send order (repeats allowed)
     */
    public static IncidentWebhookDigest of(
            Map<Transition, Long> counts,
            List<Long> incidentIds,
            List<String> episodeKeys,
            String linkBaseUrl,
            Instant now) {
        Map<Transition, Long> all = new EnumMap<>(Transition.class);
        for (Transition transition : Transition.values()) {
            all.put(transition, counts.getOrDefault(transition, 0L));
        }
        List<Long> distinct = incidentIds.stream().distinct().toList();
        String link = linkBaseUrl == null || linkBaseUrl.isBlank()
                ? null
                : linkBaseUrl.strip().replaceAll("/+$", "") + "/incidents";
        return new IncidentWebhookDigest(
                "digest:" + now,
                KIND,
                all.values().stream().mapToLong(Long::longValue).sum(),
                all,
                distinct.size(),
                distinct.stream().limit(MAX_INCIDENT_IDS).toList(),
                List.of(), // RED stub (#978)
                0,
                link,
                now.toString());
    }

    /** The exact bytes that are signed and sent. */
    public byte[] toJson() {
        try {
            return JSON.writeValueAsBytes(this);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("incident webhook digest " + dedupKey + " is not serializable", e);
        }
    }
}
