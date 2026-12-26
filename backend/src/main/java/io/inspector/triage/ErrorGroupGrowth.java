package io.inspector.triage;

import io.inspector.attention.ResurfaceThresholdEstimator;
import io.inspector.incident.Incident;
import io.inspector.incident.IncidentRepository;
import java.time.Instant;
import java.util.List;
import org.springframework.stereotype.Component;

@Component
public class ErrorGroupGrowth {

    /** One acknowledgement whose group grew: {@code ackId} is the lowest of its slice row ids. */
    public record Grown(Incident incident, long ackId, List<Long> rowIds) {}

    public ErrorGroupGrowth(
            ErrorGroupAckRepository acks, IncidentRepository incidents, ResurfaceThresholdEstimator threshold) {}

    public List<Grown> unannounced(Instant cutoff) {
        return List.of(); // RED stub (#977)
    }

    public void markAnnounced(Grown grown, Instant at) {
        // RED stub (#977)
    }
}
