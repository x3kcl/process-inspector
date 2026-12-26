package io.inspector.triage;

import io.inspector.attention.ResurfaceThresholdEstimator;
import io.inspector.incident.Incident;
import io.inspector.incident.IncidentRepository;
import io.inspector.incident.IncidentState;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.springframework.stereotype.Component;

/**
 * Which acknowledged error groups grew past their acknowledged count and were not announced by the
 * incident webhook yet (P-71c). Growth is a label the triage page computes when it renders; here
 * the same rule ({@link ErrorGroupAckPolicy#grew}, same threshold) is applied to stored state only:
 * the acknowledgement rows and the incident ledger's last observation. No engine is asked.
 *
 * <p>Growth counts even when the triage page shows the stronger label {@code new-version}. One
 * entry per acknowledgement: its slice rows are stamped together, and re-acknowledging replaces
 * them, so a new acknowledgement can be announced again.
 */
@Component
public class ErrorGroupGrowth {

    /** One acknowledgement whose group grew: {@code ackId} is the lowest of its slice row ids. */
    public record Grown(Incident incident, long ackId, List<Long> rowIds) {}

    private record Signature(String hash, int algoVersion) {}

    private final ErrorGroupAckRepository acks;
    private final IncidentRepository incidents;
    private final ResurfaceThresholdEstimator threshold;

    public ErrorGroupGrowth(
            ErrorGroupAckRepository acks, IncidentRepository incidents, ResurfaceThresholdEstimator threshold) {
        this.acks = acks;
        this.incidents = incidents;
        this.threshold = threshold;
    }

    /**
     * The grown acknowledgements without a sent-marker, oldest first. A class without an incident
     * is left out, and so is one whose incident is RESOLVED (its return is a REGRESSED event), one
     * last observed before {@code cutoff}, and one not observed again since the acknowledgement:
     * the ledger's total is then older than the acknowledged one.
     */
    public List<Grown> unannounced(Instant cutoff) {
        Map<Signature, List<ErrorGroupAck>> bySignature = new LinkedHashMap<>();
        for (ErrorGroupAck row : acks.findWebhookGrewUnsent()) {
            bySignature
                    .computeIfAbsent(
                            new Signature(row.getSignatureHash(), row.getAlgoVersion()), key -> new ArrayList<>())
                    .add(row);
        }
        List<Grown> grown = new ArrayList<>();
        bySignature.forEach((signature, rows) -> {
            Optional<Incident> incident =
                    incidents.findBySignatureHashAndAlgoVersion(signature.hash(), signature.algoVersion());
            if (incident.isPresent() && grewSince(incident.get(), signature, rows, cutoff)) {
                List<Long> ids = rows.stream().map(ErrorGroupAck::getId).toList();
                grown.add(new Grown(
                        incident.get(),
                        ids.stream().mapToLong(Long::longValue).min().orElseThrow(),
                        ids));
            }
        });
        return grown;
    }

    private boolean grewSince(Incident incident, Signature signature, List<ErrorGroupAck> rows, Instant cutoff) {
        Instant seen = incident.getLastSeen();
        if (incident.getState() == IncidentState.RESOLVED
                || seen.isBefore(cutoff)
                || rows.stream().anyMatch(row -> !seen.isAfter(row.getAcknowledgedAt()))) {
            return false;
        }
        long acknowledged =
                rows.stream().mapToLong(ErrorGroupAck::getAcknowledgedCount).sum();
        return ErrorGroupAckPolicy.grew(
                incident.getLastTotal(),
                acknowledged,
                threshold.thresholdPct(signature.hash(), signature.algoVersion()));
    }

    /** Stamps every slice row of the acknowledgement; rows replaced in the meantime are not touched. */
    public void markAnnounced(Grown grown, Instant at) {
        acks.markWebhookGrewSent(grown.rowIds(), at);
    }
}
