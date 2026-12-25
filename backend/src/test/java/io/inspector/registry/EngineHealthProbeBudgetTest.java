package io.inspector.registry;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import io.inspector.client.DmnApiClient;
import io.inspector.client.EngineInfoRecord;
import io.inspector.client.ProcessApiClient;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.snapshot.SnapshotCountRepository;
import io.inspector.snapshot.StartByKeyRepository;
import io.inspector.snapshot.ThroughputBoard;
import io.inspector.snapshot.ThroughputBoard.ThroughputTile;
import io.inspector.support.TestEngines;
import io.micrometer.core.instrument.Timer;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

/**
 * Rung 1: what one health cycle may cost. One aggregate read of the snapshot store per engine (no entity
 * hydration), a bounded number of engines probed at once, and a timer around the whole cycle.
 */
class EngineHealthProbeBudgetTest {

    private static final Instant T0 = Instant.parse("2026-12-25T10:00:00Z");

    private final ProcessApiClient flowable = mock(ProcessApiClient.class);
    private final DmnApiClient dmn = mock(DmnApiClient.class);
    private final SnapshotCountRepository snapshots = mock(SnapshotCountRepository.class);
    private final EngineRegistry registry = mock(EngineRegistry.class);
    private final SimpleMeterRegistry metrics = new SimpleMeterRegistry();
    private final Clock clock = Clock.fixed(T0, ZoneOffset.UTC);
    private final EngineConfig engine = TestEngines.engine("eng", "http://localhost:1");

    private EngineHealthService service(int parallelism) {
        return new EngineHealthService(
                registry,
                flowable,
                dmn,
                clock,
                snapshots,
                mock(StartByKeyRepository.class),
                Duration.ofHours(6),
                parallelism,
                metrics);
    }

    private static Object[] row(String lane, int width, int window, long sum, int n) {
        return new Object[] {lane, width, window, sum, (long) n};
    }

    @Test
    void oneProbeReadsTheSnapshotStoreOnceAndHydratesNoRows() {
        when(flowable.engineInfo(any(), any())).thenReturn(new EngineInfoRecord("flowable", "7.1.0"));

        service(8).probeOne(engine);

        verify(snapshots, times(1)).windowSums(eq("eng"), eq(T0.minus(Duration.ofDays(8))));
        verify(snapshots, never())
                .findByEngineIdAndLaneAndSampledAtGreaterThanEqualOrderBySampledAtDesc(any(), any(), any());
    }

    @Test
    void theWindowSumsBecomeTheTilesWithCurrentAndMedianReference() {
        when(flowable.engineInfo(any(), any())).thenReturn(new EngineInfoRecord("flowable", "7.1.0"));
        List<Object[]> rows = new ArrayList<>();
        // starts, 10 wide: a full current window and three full previous ones (median of 4, 9, 6 is 6);
        // the fifth window is partial and must not enter the reference.
        rows.add(row("PROC_STARTED", 10, 0, 12, 10));
        rows.add(row("PROC_STARTED", 10, 1, 4, 10));
        rows.add(row("PROC_STARTED", 10, 2, 9, 10));
        rows.add(row("PROC_STARTED", 10, 3, 6, 10));
        rows.add(row("PROC_STARTED", 10, 4, 100, 9));
        // starts, 60 wide: only a partial newest window, so a current value and no reference.
        rows.add(row("PROC_STARTED", 60, 0, 131, 49));
        // finishes: a full current window, no previous one.
        rows.add(row("PROC_FINISHED", 10, 0, 7, 10));
        // tasks created: two previous windows; the median of an even count is the upper one.
        rows.add(row("TASK_CREATED", 10, 0, 1, 10));
        rows.add(row("TASK_CREATED", 10, 1, 3, 10));
        rows.add(row("TASK_CREATED", 10, 2, 5, 10));
        when(snapshots.windowSums(any(), any())).thenReturn(rows);

        ThroughputBoard board = service(8).probeOne(engine).throughput();

        assertThat(board.starts10m()).isEqualTo(new ThroughputTile(12L, 6L));
        assertThat(board.starts1h()).isEqualTo(new ThroughputTile(131L, null));
        assertThat(board.starts24h()).isEqualTo(new ThroughputTile(null, null));
        assertThat(board.finishes10m()).isEqualTo(new ThroughputTile(7L, null));
        assertThat(board.tasksCreated10m()).isEqualTo(new ThroughputTile(1L, 5L));
        assertThat(board.tasksCompleted10m()).isEqualTo(new ThroughputTile(null, null));
        assertThat(board.casesStarted10m()).isEqualTo(new ThroughputTile(null, null));
    }

    @Test
    void aCycleNeverProbesMoreEnginesAtOnceThanTheFanOutParallelism() throws Exception {
        List<EngineConfig> engines = new ArrayList<>();
        for (int i = 0; i < 20; i++) {
            engines.add(TestEngines.engine("eng-" + i, "http://localhost:1"));
        }
        when(registry.all()).thenReturn(engines);
        AtomicInteger inFlight = new AtomicInteger();
        AtomicInteger peak = new AtomicInteger();
        CountDownLatch gate = new CountDownLatch(1);
        when(flowable.engineInfo(any(), any())).thenAnswer(call -> {
            peak.accumulateAndGet(inFlight.incrementAndGet(), Math::max);
            try {
                gate.await(10, TimeUnit.SECONDS);
            } finally {
                inFlight.decrementAndGet();
            }
            return new EngineInfoRecord("flowable", "7.1.0");
        });
        EngineHealthService service = service(2);

        Thread cycle = Thread.ofPlatform().start(service::probeAll);
        try {
            await().atMost(Duration.ofSeconds(5)).until(() -> inFlight.get() >= 2);
        } finally {
            gate.countDown();
        }
        cycle.join(Duration.ofSeconds(10));

        assertThat(cycle.isAlive()).isFalse();
        assertThat(peak.get()).isEqualTo(2);
        verify(registry, times(20)).updateHealth(any(), any());
        service.shutdown();
    }

    @Test
    void aCycleIsTimedOnce() {
        when(registry.all()).thenReturn(List.of(engine));
        when(flowable.engineInfo(any(), any())).thenReturn(new EngineInfoRecord("flowable", "7.1.0"));
        EngineHealthService service = service(8);

        service.probeAll();

        assertThat(metrics.find("health_probe_cycle_seconds").timers())
                .extracting(Timer::count)
                .containsExactly(1L);
        service.shutdown();
    }
}
