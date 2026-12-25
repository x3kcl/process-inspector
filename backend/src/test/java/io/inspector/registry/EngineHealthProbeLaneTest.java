package io.inspector.registry;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import io.inspector.client.DmnApiClient;
import io.inspector.client.EngineInfoRecord;
import io.inspector.client.GuardedCaller.CallPriority;
import io.inspector.client.ProcessApiClient;
import io.inspector.client.ProcessApiClient.JobLaneKind;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.snapshot.SnapshotCountRepository;
import io.inspector.snapshot.StartByKeyRepository;
import io.inspector.support.TestEngines;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Rung 1: which lane the health probe's legs run on, and how often the static capability probes are asked.
 * The periodic job-lane legs belong on the BACKGROUND (sampler) lane so they never take the interactive
 * permits; the IDM and DMN answers change as rarely as the history level and are cached the same way.
 */
class EngineHealthProbeLaneTest {

    private static final Instant T0 = Instant.parse("2026-12-25T10:00:00Z");

    private final ProcessApiClient flowable = mock(ProcessApiClient.class);
    private final DmnApiClient dmn = mock(DmnApiClient.class);
    private final MutableClock clock = new MutableClock(T0);
    private final EngineConfig engine = TestEngines.engine("eng", "http://localhost:1");
    private EngineHealthService service;

    @BeforeEach
    void setUp() {
        when(flowable.engineInfo(any(), any())).thenReturn(new EngineInfoRecord("flowable", "7.1.0"));
        when(flowable.probeActivityHistory(any(), any())).thenReturn(true);
        when(flowable.probeIdm(any(), any())).thenReturn(true);
        when(dmn.probe(any(), any())).thenReturn(true);
        // Non-empty lanes, so the two "oldest job" legs are asked as well.
        when(flowable.countJobs(any(), any(), any())).thenReturn(3L);
        when(flowable.countJobsIfSupported(any(), any(), any())).thenReturn(2L);
        service = new EngineHealthService(
                mock(EngineRegistry.class),
                flowable,
                dmn,
                clock,
                mock(SnapshotCountRepository.class),
                mock(StartByKeyRepository.class));
    }

    private void capabilityProbes(int expected) {
        verify(flowable, times(expected)).probeIdm(engine, CallPriority.INTERACTIVE);
        verify(dmn, times(expected)).probe(engine, CallPriority.INTERACTIVE);
    }

    @Test
    void theJobLaneLegsRunOnTheBackgroundLaneAndOnlyEngineInfoAndCapabilitiesStayInteractive() {
        EngineHealth health = service.probeOne(engine);

        assertThat(health.error()).isNull();
        for (JobLaneKind kind : new JobLaneKind[] {
            JobLaneKind.EXECUTABLE, JobLaneKind.TIMER, JobLaneKind.SUSPENDED, JobLaneKind.DEADLETTER
        }) {
            verify(flowable).countJobs(engine, CallPriority.BACKGROUND, kind);
        }
        verify(flowable).countJobsIfSupported(engine, CallPriority.BACKGROUND, JobLaneKind.HISTORY);
        verify(flowable).countOverdueTimers(eq(engine), eq(CallPriority.BACKGROUND), any());
        verify(flowable).oldestExecutableJob(engine, CallPriority.BACKGROUND);
        verify(flowable).oldestHistoryJob(engine, CallPriority.BACKGROUND);
        verify(flowable, never()).countJobs(any(), eq(CallPriority.INTERACTIVE), any());
        verify(flowable, never()).countJobsIfSupported(any(), eq(CallPriority.INTERACTIVE), any());
        verify(flowable, never()).countOverdueTimers(any(), eq(CallPriority.INTERACTIVE), any());
        verify(flowable, never()).oldestExecutableJob(any(), eq(CallPriority.INTERACTIVE));
        verify(flowable, never()).oldestHistoryJob(any(), eq(CallPriority.INTERACTIVE));
        verify(flowable).engineInfo(engine, CallPriority.INTERACTIVE);
        verify(flowable).probeActivityHistory(engine, CallPriority.INTERACTIVE);
        capabilityProbes(1);
    }

    @Test
    void tenSweepsAskIdmAndDmnOnceAndKeepReportingTheCachedAnswers() {
        service.probeOne(engine);
        for (int i = 0; i < 9; i++) {
            clock.advance(Duration.ofSeconds(30));
            service.probeOne(engine);
        }

        capabilityProbes(1);
        EngineCapabilities last = service.probeOne(engine).capabilities();
        assertThat(last.idm()).isTrue();
        assertThat(last.dmnHistory()).isTrue();
        capabilityProbes(1);
    }

    @Test
    void aDefiniteNoIsCachedToo() {
        when(flowable.probeIdm(any(), any())).thenReturn(false);
        when(dmn.probe(any(), any())).thenReturn(false);

        service.probeOne(engine);
        EngineCapabilities again = service.probeOne(engine).capabilities();

        capabilityProbes(1);
        assertThat(again.idm()).isFalse();
        assertThat(again.dmnHistory()).isFalse();
    }

    @Test
    void aChangedEngineVersionProbesAgainOnce() {
        service.probeOne(engine);
        when(flowable.engineInfo(any(), any())).thenReturn(new EngineInfoRecord("flowable", "7.2.0"));
        service.probeOne(engine);
        service.probeOne(engine);

        capabilityProbes(2);
    }

    @Test
    void theAnswersExpireAfterTheTtlAndNotBefore() {
        service.probeOne(engine);
        clock.advance(Duration.ofHours(6).minusSeconds(1));
        service.probeOne(engine);
        capabilityProbes(1);

        clock.advance(Duration.ofSeconds(1));
        service.probeOne(engine);
        service.probeOne(engine);

        capabilityProbes(2);
    }

    @Test
    void anEngineThatWentUnreachableAndCameBackProbesAgainOnce() {
        service.probeOne(engine);
        doThrow(new IllegalStateException("connection refused")).when(flowable).engineInfo(any(), any());
        assertThat(service.probeOne(engine).reachable()).isFalse();
        doReturn(new EngineInfoRecord("flowable", "7.1.0")).when(flowable).engineInfo(any(), any());
        service.probeOne(engine);
        service.probeOne(engine);

        capabilityProbes(2);
    }

    @Test
    void aProbeThatThrowsIsReportedAsAbsentNotCachedAndRetriedOnTheNextSweep() {
        when(flowable.probeIdm(any(), any()))
                .thenThrow(new IllegalStateException("read timed out"))
                .thenReturn(true);
        when(dmn.probe(any(), any()))
                .thenThrow(new IllegalStateException("read timed out"))
                .thenReturn(true);

        EngineHealth failed = service.probeOne(engine);
        assertThat(failed.error()).isNull();
        assertThat(failed.capabilities().idm()).isFalse();
        assertThat(failed.capabilities().dmnHistory()).isFalse();

        EngineCapabilities retried = service.probeOne(engine).capabilities();
        assertThat(retried.idm()).isTrue();
        assertThat(retried.dmnHistory()).isTrue();
        service.probeOne(engine);
        capabilityProbes(2);
    }

    private static final class MutableClock extends Clock {
        private final AtomicReference<Instant> now;

        MutableClock(Instant start) {
            this.now = new AtomicReference<>(start);
        }

        void advance(Duration d) {
            now.updateAndGet(i -> i.plus(d));
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now.get();
        }
    }
}
