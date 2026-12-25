package io.inspector.snapshot;

import java.time.Instant;
import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

/**
 * The snapshot time-series store (V5__triage_snapshot.sql). Writes are the idempotent
 * {@code ON CONFLICT} upsert below — a poll is not a mutation, so there is no audit rail and no
 * {@code EntityManager.persist}; reads serve the trend UI (slice 2, R-BAU-08 sparklines).
 */
public interface SnapshotCountRepository extends JpaRepository<SnapshotCount, Long> {

    /**
     * Idempotent write of one lane's count at one bucket. A re-fire in the same bucket (scheduler
     * overlap / restart) overwrites the same {@code (engine, lane, sampled_at)} row rather than
     * inserting a duplicate. {@code lane} is passed as its {@code name()} to match the
     * {@code @Enumerated(STRING)} storage and the {@code triage_snapshot_lane_valid} CHECK.
     */
    @Modifying
    @Transactional
    @Query(value = """
                    INSERT INTO triage_snapshot (engine_id, lane, count, sampled_at)
                    VALUES (:engineId, :lane, :count, :sampledAt)
                    ON CONFLICT (engine_id, lane, sampled_at)
                    DO UPDATE SET count = EXCLUDED.count
                    """, nativeQuery = true)
    int upsert(
            @Param("engineId") String engineId,
            @Param("lane") String lane,
            @Param("count") long count,
            @Param("sampledAt") Instant sampledAt);

    /** One engine+lane trend window, newest first (the slice-2 read path). */
    List<SnapshotCount> findByEngineIdAndLaneAndSampledAtGreaterThanEqualOrderBySampledAtDesc(
            String engineId, SnapshotLane lane, Instant since);

    /**
     * Every lane of every engine over a window, ascending — the trend query reads this once and
     * groups by {@code (engine, lane)} in memory (small: engines × 6 lanes × buckets/window).
     */
    List<SnapshotCount> findBySampledAtGreaterThanEqualOrderByEngineIdAscLaneAscSampledAtAsc(Instant since);

    /** All lanes an engine wrote at one bucket — used to assert a sample landed whole. */
    List<SnapshotCount> findByEngineIdAndSampledAtOrderByLane(String engineId, Instant sampledAt);

    /**
     * The throughput tiles of one engine in one read (#876): per lane the buckets are numbered newest first
     * and cut into windows of {@code width} buckets; a row is {@code (lane, width, window index with 0 =
     * newest, sum of counts, bucket count)}. Width 10 on the five throughput lanes, 60 and 1440 on
     * PROC_STARTED only, at most eight windows each ({@link ThroughputWindows} maps the rows to tiles).
     * Aggregated in the database, so no {@link SnapshotCount} entity is hydrated.
     */
    @Query(value = """
                    WITH ranked AS (
                        SELECT lane, count,
                               row_number() OVER (PARTITION BY lane ORDER BY sampled_at DESC) AS rn
                        FROM triage_snapshot
                        WHERE engine_id = :engineId
                          AND sampled_at >= :since
                          AND lane IN ('PROC_STARTED', 'PROC_FINISHED', 'TASK_CREATED', 'TASK_COMPLETED',
                                       'CASE_STARTED')
                    )
                    SELECT r.lane, w.width, (r.rn - 1) / w.width AS win, SUM(r.count) AS total, COUNT(*) AS buckets
                    FROM ranked r
                    JOIN (VALUES (10), (60), (1440)) AS w(width)
                      ON w.width = 10 OR r.lane = 'PROC_STARTED'
                    WHERE r.rn <= 8 * w.width
                    GROUP BY r.lane, w.width, (r.rn - 1) / w.width
                    """, nativeQuery = true)
    List<Object[]> windowSums(@Param("engineId") String engineId, @Param("since") Instant since);
}
