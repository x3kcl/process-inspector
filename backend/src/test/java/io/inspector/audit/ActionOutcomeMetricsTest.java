package io.inspector.audit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.inspector.bulk.BulkJob;
import io.inspector.bulk.BulkJobRepository;
import io.inspector.config.InspectorProperties;
import io.inspector.support.TestEngines;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Meter;
import io.micrometer.core.instrument.Tag;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.transaction.PlatformTransactionManager;

/**
 * P-75: every single-action audit row that reaches a final outcome is counted once, and every
 * PENDING row the reconciler gives up on is counted once. A row that could not be saved is not.
 */
class ActionOutcomeMetricsTest {

    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");
    private static final String OUTCOMES = "action_outcomes_total";
    private static final String SWEPT = "audit_pending_swept_total";

    private final AuditEntryRepository repository = mock(AuditEntryRepository.class);
    private final BulkJobRepository bulkJobs = mock(BulkJobRepository.class);
    private final SimpleMeterRegistry metrics = new SimpleMeterRegistry();
    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
    private final ObjectMapper mapper = new ObjectMapper();
    private final AuditService service =
            new AuditService(repository, mapper, clock, metrics, mock(PlatformTransactionManager.class));
    private final AuditPendingSweeper sweeper = new AuditPendingSweeper(
            repository,
            bulkJobs,
            new InspectorProperties(
                    null, null, null, null, null, null, List.of(TestEngines.engine("engine-a", "http://localhost:1"))),
            clock,
            mapper,
            metrics);

    private static AuditEntry pending(String action, String payloadJson) {
        return new AuditEntry(
                UUID.randomUUID(),
                "corr",
                "resp",
                NOW.minusSeconds(3600),
                "engine-a",
                null,
                "pi-1",
                action,
                "ops-4711 incident",
                null,
                payloadJson,
                false);
    }

    private void savesSucceed() {
        when(repository.saveAndFlush(any(AuditEntry.class))).thenAnswer(inv -> inv.getArgument(0));
    }

    private Double outcomes(String action, String outcome) {
        Counter counter = metrics.find(OUTCOMES)
                .tag("action", action)
                .tag("outcome", outcome)
                .counter();
        return counter == null ? null : counter.count();
    }

    private Double swept() {
        Counter counter = metrics.find(SWEPT).counter();
        return counter == null ? null : counter.count();
    }

    @Test
    void closeCountsEachOutcomeOnceUnderTheEntrysAction() {
        savesSucceed();

        service.close(pending("retry-job", "{}"), AuditOutcome.ok, 204, null, true);
        service.close(pending("retry-job", "{}"), AuditOutcome.failed, 409, "conflict", false);
        service.close(pending("suspend", "{}"), AuditOutcome.unknown, null, null, false);
        service.close(pending("suspend", "{}"), AuditOutcome.unknown, null, null, false);

        assertThat(outcomes("retry-job", "ok")).isEqualTo(1.0);
        assertThat(outcomes("retry-job", "failed")).isEqualTo(1.0);
        assertThat(outcomes("suspend", "unknown")).isEqualTo(2.0);
        assertThat(metrics.find(OUTCOMES).counters()).hasSize(3);
    }

    @Test
    void outcomeLabelsAreExactlyActionAndOutcome() {
        savesSucceed();

        service.close(pending("retry-job", "{}"), AuditOutcome.ok, 204, null, true);

        assertThat(metrics.find(OUTCOMES).counters()).hasSize(1);
        assertThat(metrics.find(OUTCOMES).counters().stream()
                        .map(Meter::getId)
                        .flatMap(id -> id.getTags().stream())
                        .map(Tag::getKey))
                .containsExactlyInAnyOrder("action", "outcome");
    }

    @Test
    void aCloseWhoseSaveFailsCountsNothing() {
        when(repository.saveAndFlush(any(AuditEntry.class)))
                .thenThrow(new DataAccessResourceFailureException("gone away"));

        service.close(pending("retry-job", "{}"), AuditOutcome.failed, 500, "boom", false);
        assertThatThrownBy(() -> service.close(pending("retry-job", "{}"), AuditOutcome.ok, 200, null, true))
                .isInstanceOf(OutcomeVerificationFailedException.class);

        assertThat(metrics.find(OUTCOMES).counters()).isEmpty();
    }

    @Test
    void sweepCountsEachRowItFlipsAndNotTheLiveBulkEnvelope() {
        savesSucceed();
        UUID jobId = UUID.randomUUID();
        AuditEntry envelope =
                pending("bulk:suspend", "{\"schema\":\"bulk/suspend/v1\",\"bulkJobId\":\"" + jobId + "\",\"items\":2}");
        AuditEntry first = pending("suspend", "{\"processInstanceId\":\"pi-1\"}");
        AuditEntry second = pending("retry-job", "{\"processInstanceId\":\"pi-2\"}");
        when(repository.findByOutcomeAndTsBefore(eq(AuditOutcome.PENDING), any()))
                .thenReturn(List.of(first, envelope, second));
        BulkJob running = new BulkJob(jobId, "resp", NOW.minusSeconds(4000), "suspend", null, null, 280, null);
        running.markRunning();
        when(bulkJobs.findByStateIn(any())).thenReturn(List.of(running));

        sweeper.sweep();

        assertThat(envelope.getOutcome()).isEqualTo(AuditOutcome.PENDING);
        assertThat(first.getOutcome()).isEqualTo(AuditOutcome.unknown);
        assertThat(swept()).isEqualTo(2.0);
    }

    @Test
    void aSweptRowWhoseSaveFailsIsNotCounted() {
        AuditEntry lost = pending("suspend", "{}");
        AuditEntry kept = pending("retry-job", "{}");
        when(repository.findByOutcomeAndTsBefore(eq(AuditOutcome.PENDING), any()))
                .thenReturn(List.of(lost, kept));
        when(repository.saveAndFlush(lost)).thenThrow(new DataAccessResourceFailureException("gone away"));
        when(repository.saveAndFlush(kept)).thenReturn(kept);

        sweeper.sweep();

        assertThat(swept()).isEqualTo(1.0);
    }

    @Test
    void theSweptCounterExistsAtZeroBeforeAnySweepSoAnIncreaseRuleHasABaseline() {
        assertThat(swept()).isEqualTo(0.0);

        sweeper.sweep();

        assertThat(swept()).isEqualTo(0.0);
    }
}
