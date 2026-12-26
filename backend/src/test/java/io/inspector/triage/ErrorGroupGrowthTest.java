package io.inspector.triage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import io.inspector.attention.ResurfaceThresholdEstimator;
import io.inspector.incident.Incident;
import io.inspector.incident.IncidentRepository;
import io.inspector.incident.IncidentState;
import io.inspector.triage.ErrorGroupGrowth.Grown;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

/**
 * Rung 1 (unit-test-patterns), P-71c: which acknowledgements count as grown, read from the stored
 * ack rows and the ledger's last observation only (no engine, no triage service to ask). The SQL
 * behind the finder and the stamp is {@code IncidentWebhookMarkerIT}.
 */
class ErrorGroupGrowthTest {

    private static final Instant ACKED_AT = Instant.parse("2026-12-01T10:00:00Z");
    private static final Instant SEEN = Instant.parse("2026-12-01T12:00:00Z");
    private static final Instant CUTOFF = SEEN.minus(Duration.ofHours(24));

    private final ErrorGroupAckRepository acks = mock(ErrorGroupAckRepository.class);
    private final IncidentRepository incidents = mock(IncidentRepository.class);
    private final ResurfaceThresholdEstimator threshold = mock(ResurfaceThresholdEstimator.class);
    private final ErrorGroupGrowth growth = new ErrorGroupGrowth(acks, incidents, threshold);

    @BeforeEach
    void theDefaultThreshold() {
        when(threshold.thresholdPct(anyString(), anyInt())).thenReturn(20);
    }

    private static ErrorGroupAck ack(long id, String signature, int algoVersion, String engineId, long count) {
        ErrorGroupAck row = new ErrorGroupAck(
                signature,
                algoVersion,
                engineId,
                "orders",
                "operator",
                "known tax-service outage",
                null,
                ACKED_AT,
                null,
                count,
                3);
        ReflectionTestUtils.setField(row, "id", id);
        return row;
    }

    private Incident incident(String signature, int algoVersion, IncidentState state, long total, Instant lastSeen) {
        Incident incident = mock(Incident.class);
        when(incident.getState()).thenReturn(state);
        when(incident.getLastTotal()).thenReturn(total);
        when(incident.getLastSeen()).thenReturn(lastSeen);
        when(incidents.findBySignatureHashAndAlgoVersion(signature, algoVersion))
                .thenReturn(Optional.of(incident));
        return incident;
    }

    private void unsent(ErrorGroupAck... rows) {
        when(acks.findWebhookGrewUnsent()).thenReturn(List.of(rows));
    }

    @Test
    void theSliceBaselinesAreSummedAndOneAcknowledgementIsOneEntryUnderItsLowestRowId() {
        unsent(ack(41, "sig", 1, "engine-a", 6), ack(40, "sig", 1, "engine-b", 4));
        Incident incident = incident("sig", 1, IncidentState.OPEN, 13, SEEN);

        List<Grown> grown = growth.unannounced(CUTOFF);

        assertThat(grown).containsExactly(new Grown(incident, 40, List.of(41L, 40L)));
    }

    @Test
    void onlyPastTheThresholdIsGrowth() {
        // 10 acknowledged, 20 %: 12 is exactly at the threshold, 13 is past it
        unsent(ack(1, "at", 1, "engine-a", 10), ack(2, "past", 1, "engine-a", 10));
        incident("at", 1, IncidentState.OPEN, 12, SEEN);
        incident("past", 1, IncidentState.OPEN, 13, SEEN);

        assertThat(growth.unannounced(CUTOFF)).extracting(Grown::ackId).containsExactly(2L);
    }

    @Test
    void theThresholdIsTheOneTheTriagePageUsesForThisClass() {
        unsent(ack(1, "tolerant", 1, "engine-a", 10), ack(2, "plain", 1, "engine-a", 10));
        when(threshold.thresholdPct("tolerant", 1)).thenReturn(50);
        incident("tolerant", 1, IncidentState.OPEN, 15, SEEN);
        incident("plain", 1, IncidentState.OPEN, 15, SEEN);

        assertThat(growth.unannounced(CUTOFF)).extracting(Grown::ackId).containsExactly(2L);
    }

    @Test
    void anObservationThatIsNotNewerThanTheAcknowledgementIsNotGrowthSinceIt() {
        unsent(
                ack(1, "older", 1, "engine-a", 10),
                ack(2, "same", 1, "engine-a", 10),
                ack(3, "newer", 1, "engine-a", 10));
        incident("older", 1, IncidentState.OPEN, 50, ACKED_AT.minusSeconds(1));
        incident("same", 1, IncidentState.OPEN, 50, ACKED_AT);
        incident("newer", 1, IncidentState.OPEN, 50, ACKED_AT.plusSeconds(1));

        assertThat(growth.unannounced(CUTOFF)).extracting(Grown::ackId).containsExactly(3L);
    }

    @Test
    void aClassLastSeenBeforeTheCutoffIsNotAnnouncedLate() {
        Instant cutoff = SEEN;
        unsent(ack(1, "gone", 1, "engine-a", 10), ack(2, "at-cutoff", 1, "engine-a", 10));
        incident("gone", 1, IncidentState.OPEN, 50, SEEN.minusSeconds(1));
        incident("at-cutoff", 1, IncidentState.OPEN, 50, SEEN);

        assertThat(growth.unannounced(cutoff)).extracting(Grown::ackId).containsExactly(2L);
    }

    @Test
    void aResolvedIncidentAndAClassWithoutAnIncidentAreLeftOutARegressedOneIsNot() {
        unsent(
                ack(1, "resolved", 1, "engine-a", 10),
                ack(2, "unknown", 1, "engine-a", 10),
                ack(3, "regressed", 1, "engine-a", 10));
        incident("resolved", 1, IncidentState.RESOLVED, 50, SEEN);
        incident("regressed", 1, IncidentState.REGRESSED, 50, SEEN);

        assertThat(growth.unannounced(CUTOFF)).extracting(Grown::ackId).containsExactly(3L);
    }

    @Test
    void anotherNormalizerGenerationIsAnotherAcknowledgement() {
        unsent(ack(1, "sig", 1, "engine-a", 10), ack(2, "sig", 2, "engine-a", 100));
        incident("sig", 2, IncidentState.OPEN, 121, SEEN);

        assertThat(growth.unannounced(CUTOFF)).extracting(Grown::rowIds).containsExactly(List.of(2L));
    }

    @Test
    void theStampCoversEverySliceRow() {
        growth.markAnnounced(new Grown(mock(Incident.class), 40, List.of(41L, 40L)), SEEN);

        verify(acks).markWebhookGrewSent(List.of(41L, 40L), SEEN);
    }

    @Test
    void theCopyThatUndoesAFailedReAcknowledgeKeepsTheStamp() {
        ErrorGroupAck announced = ack(1, "sig", 1, "engine-a", 10);
        ReflectionTestUtils.setField(announced, "webhookGrewSentAt", SEEN);

        assertThat(announced.detachedCopy().getWebhookGrewSentAt()).isEqualTo(SEEN);
    }
}
