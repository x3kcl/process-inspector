package io.inspector.snapshot;

import static org.assertj.core.api.Assertions.assertThat;

import io.inspector.snapshot.ThroughputBoard.ThroughputTile;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;

/**
 * {@link SnapshotCountRepository#windowSums} against a real Postgres 16 (Testcontainers, no engine): the
 * native window query plus {@link ThroughputWindows} must give the same tiles as the per-lane row read
 * through {@link ThroughputComparison#of} that it replaced (#876). Engine ids are per-run UUIDs.
 * Nightly {@code container-its}.
 */
@SpringBootTest(properties = {"ENGINE_A_PASSWORD=test", "inspector.snapshot.enabled=false"})
@ActiveProfiles("it-actions")
class ThroughputWindowQueryIT {

    private static final Instant NOW = Instant.parse("2026-12-20T12:00:00Z");
    private static final Instant SINCE = NOW.minus(Duration.ofDays(8));

    private static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    static {
        POSTGRES.start();
    }

    @DynamicPropertySource
    static void datasource(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
    }

    @Autowired
    SnapshotCountRepository snapshots;

    /** One bucket per minute going back from NOW, with counts that differ from window to window. */
    private void seed(String engineId, SnapshotLane lane, int buckets) {
        for (int i = 0; i < buckets; i++) {
            snapshots.upsert(engineId, lane.name(), (i * 7L + lane.ordinal()) % 13, NOW.minusSeconds(60L * i));
        }
    }

    /** The read this query replaced: all rows of the lane, newest first, through ThroughputComparison. */
    private ThroughputTile old(String engineId, SnapshotLane lane, int width) {
        List<Long> newestFirst = new ArrayList<>();
        snapshots
                .findByEngineIdAndLaneAndSampledAtGreaterThanEqualOrderBySampledAtDesc(engineId, lane, SINCE)
                .forEach(row -> newestFirst.add(row.getCount()));
        ThroughputComparison.Windows windows = ThroughputComparison.of(newestFirst, width);
        return new ThroughputTile(windows.current(), windows.referenceMedian());
    }

    @Test
    void theAggregateReadGivesTheSameTilesAsTheRowRead() {
        String engineId = "it-" + UUID.randomUUID();
        seed(engineId, SnapshotLane.PROC_STARTED, 125); // 10 wide: over eight windows; 60: one previous, a tail
        seed(engineId, SnapshotLane.PROC_FINISHED, 7); // a partial newest window
        seed(engineId, SnapshotLane.TASK_CREATED, 10); // exactly one full window
        seed(engineId, SnapshotLane.TASK_COMPLETED, 25); // one previous window and a partial tail
        seed(engineId, SnapshotLane.ACTIVE, 30); // not a throughput lane
        seed("other-" + engineId, SnapshotLane.CASE_STARTED, 30); // another engine
        snapshots.upsert(engineId, SnapshotLane.PROC_FINISHED.name(), 999, SINCE.minusSeconds(60)); // too old

        List<Object[]> rows = snapshots.windowSums(engineId, SINCE);
        ThroughputWindows windows = ThroughputWindows.of(rows);

        assertThat(windows.tile(SnapshotLane.PROC_STARTED, 10)).isEqualTo(old(engineId, SnapshotLane.PROC_STARTED, 10));
        assertThat(windows.tile(SnapshotLane.PROC_STARTED, 60)).isEqualTo(old(engineId, SnapshotLane.PROC_STARTED, 60));
        assertThat(windows.tile(SnapshotLane.PROC_STARTED, 1440))
                .isEqualTo(old(engineId, SnapshotLane.PROC_STARTED, 1440));
        assertThat(windows.tile(SnapshotLane.PROC_FINISHED, 10))
                .isEqualTo(old(engineId, SnapshotLane.PROC_FINISHED, 10));
        assertThat(windows.tile(SnapshotLane.TASK_CREATED, 10)).isEqualTo(old(engineId, SnapshotLane.TASK_CREATED, 10));
        assertThat(windows.tile(SnapshotLane.TASK_COMPLETED, 10))
                .isEqualTo(old(engineId, SnapshotLane.TASK_COMPLETED, 10));
        assertThat(windows.tile(SnapshotLane.CASE_STARTED, 10)).isEqualTo(new ThroughputTile(null, null));
        // The fixture is not degenerate: every shape of tile is present.
        assertThat(windows.tile(SnapshotLane.PROC_STARTED, 10).reference()).isNotNull();
        assertThat(windows.tile(SnapshotLane.PROC_STARTED, 60).reference()).isNotNull();
        assertThat(windows.tile(SnapshotLane.PROC_STARTED, 1440).reference()).isNull();
        assertThat(windows.tile(SnapshotLane.PROC_FINISHED, 10).current()).isNotNull();
        // Bounded: starts give eight 10-wide windows (of twelve), three 60-wide and one 1440-wide.
        assertThat(rows).hasSize(8 + 3 + 1 + 1 + 1 + 3);
        assertThat(rows).allSatisfy(row -> assertThat(String.valueOf(row[0])).isNotEqualTo("ACTIVE"));
    }

    @Test
    void anEngineWithoutSamplesHasNoRows() {
        assertThat(snapshots.windowSums("it-" + UUID.randomUUID(), SINCE)).isEmpty();
    }
}
