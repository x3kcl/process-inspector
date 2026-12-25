package io.inspector.incident;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

/** The episode store (V18, INCIDENT-LEDGER.md §3.2) — one row per open→resolve cycle. */
public interface IncidentEpisodeRepository extends JpaRepository<IncidentEpisode, Long> {

    /** Start of the oldest episode that is still open; empty when none is (P-70 gauge). */
    @Query("select min(e.startedAt) from IncidentEpisode e where e.endedAt is null")
    Optional<Instant> oldestLiveStartedAt();

    /** The live episode (exactly one per non-RESOLVED incident — service invariant). */
    Optional<IncidentEpisode> findFirstByIncidentIdAndEndedAtIsNullOrderByStartedAtDesc(long incidentId);

    /** The per-episode history, newest first (idx_incident_episode_incident). */
    List<IncidentEpisode> findByIncidentIdOrderByStartedAtDesc(long incidentId);

    /** The LAST episode regardless of liveness — the reopen verb's target (INCIDENT-LEDGER §3.2). */
    Optional<IncidentEpisode> findFirstByIncidentIdOrderByStartedAtDesc(long incidentId);

    /**
     * The attention score's M factor and the §3.2 ack-expiry suggestion (ALARM-COST-MODEL.md §6,
     * #353): every CLOSED episode's duration in seconds, as {@code Object[]{incidentId,
     * seconds}}. Live episodes are excluded — an unfinished episode has no MTTR, and treating
     * "still broken" as "took this long" would be the exact dishonesty §6's honesty rails forbid.
     *
     * <p>Deliberately unbounded-by-window and unpaged: episode cardinality is
     * {@code 1 + regression_count} per incident and every regression needs a human resolve in
     * between (INCIDENT-LEDGER §3.2) — a pathological ledger has dozens, not thousands.
     */
    @Query(value = """
                    SELECT incident_id, EXTRACT(EPOCH FROM (ended_at - started_at))
                    FROM incident_episode
                    WHERE ended_at IS NOT NULL
                    """, nativeQuery = true)
    List<Object[]> closedEpisodeDurationSeconds();

    /**
     * The S3 resolve stamp (INCIDENT-LEDGER §3.2): closes one episode with the resolve metadata
     * — {@code ended_at}/{@code resolved_by}/{@code resolve_reason}/{@code ticket_id} live HERE,
     * not on {@code incident}. Conditional on the episode still being live, so it doubles as the
     * reopen-compensation restore (a just-reopened episode is live again). 0 rows = already
     * closed by a racer — skip quietly.
     */
    @Modifying
    @Transactional
    @Query(value = """
                    UPDATE incident_episode
                    SET ended_at = :endedAt,
                        resolved_by = :resolvedBy,
                        resolve_reason = :resolveReason,
                        ticket_id = :ticketId
                    WHERE id = :id AND ended_at IS NULL
                    """, nativeQuery = true)
    int closeEpisode(
            @Param("id") long id,
            @Param("endedAt") Instant endedAt,
            @Param("resolvedBy") String resolvedBy,
            @Param("resolveReason") String resolveReason,
            @Param("ticketId") String ticketId);

    /**
     * The S3 reopen (human undo, INCIDENT-LEDGER §3.2): the LAST episode goes live again —
     * {@code ended_at} back to NULL and the resolve metadata cleared — rather than minting a new
     * one ({@code regression_count} stays honest: a mistaken resolve was never a regression).
     * Also the resolve verb's audit-failure compensation (undoes {@link #closeEpisode}).
     */
    @Modifying
    @Transactional
    @Query(value = """
                    UPDATE incident_episode
                    SET ended_at = NULL,
                        resolved_by = NULL,
                        resolve_reason = NULL,
                        ticket_id = NULL
                    WHERE id = :id AND ended_at IS NOT NULL
                    """, nativeQuery = true)
    int reopenEpisode(@Param("id") long id);

    /**
     * Bumps the LIVE episode's peak to the cycle's observed total, monotonically ({@code
     * GREATEST} — a dipping total never lowers a peak). No-ops harmlessly (0 rows) when no
     * episode is live, e.g. after an interleaved resolve — the skip-quietly doctrine.
     */
    @Modifying
    @Transactional
    @Query(value = """
                    UPDATE incident_episode
                    SET peak_total = GREATEST(peak_total, :total)
                    WHERE incident_id = :incidentId AND ended_at IS NULL
                    """, nativeQuery = true)
    int bumpLivePeak(@Param("incidentId") long incidentId, @Param("total") long total);

    /* ---------- incident webhook sent-markers (V30, P-71a) ---------- */

    /**
     * Episodes whose start event (OPEN or REGRESSED) was not sent yet, oldest first. {@code
     * cutoff} is inclusive: an episode that started before it is given up, never sent late.
     */
    @Query(value = """
                    SELECT * FROM incident_episode
                    WHERE webhook_start_sent_at IS NULL AND started_at >= :cutoff
                    ORDER BY started_at, id
                    LIMIT :limit
                    """, nativeQuery = true)
    List<IncidentEpisode> findWebhookStartUnsent(@Param("cutoff") Instant cutoff, @Param("limit") int limit);

    /** Stamps the start marker once: 1 = stamped now, 0 = it was already set (never moved). */
    @Modifying
    @Transactional
    @Query(value = """
                    UPDATE incident_episode
                    SET webhook_start_sent_at = :at
                    WHERE id = :id AND webhook_start_sent_at IS NULL
                    """, nativeQuery = true)
    int markWebhookStartSent(@Param("id") long id, @Param("at") Instant at);

    /** Ended episodes whose RESOLVED event was not sent yet, oldest end first; cutoff as above. */
    @Query(value = """
                    SELECT * FROM incident_episode
                    WHERE ended_at IS NOT NULL AND webhook_end_sent_at IS NULL AND ended_at >= :cutoff
                    ORDER BY ended_at, id
                    LIMIT :limit
                    """, nativeQuery = true)
    List<IncidentEpisode> findWebhookEndUnsent(@Param("cutoff") Instant cutoff, @Param("limit") int limit);

    /**
     * Stamps the end marker once (1, then 0). Deliberately NOT conditional on the episode still
     * being ended: if a human reopened it between the send and this stamp, the stamp must land so
     * that {@link #findWebhookReopened} reports the episode on the next cycle.
     */
    @Modifying
    @Transactional
    @Query(value = """
                    UPDATE incident_episode
                    SET webhook_end_sent_at = :at
                    WHERE id = :id AND webhook_end_sent_at IS NULL
                    """, nativeQuery = true)
    int markWebhookEndSent(@Param("id") long id, @Param("at") Instant at);

    /** Live episodes whose RESOLVED event was sent: a human reopened them ({@link #reopenEpisode}). */
    @Query(value = """
                    SELECT * FROM incident_episode
                    WHERE ended_at IS NULL AND webhook_end_sent_at IS NOT NULL
                    ORDER BY id
                    LIMIT :limit
                    """, nativeQuery = true)
    List<IncidentEpisode> findWebhookReopened(@Param("limit") int limit);

    /** After the REOPENED event: clears the end marker so the next resolve is announced again. */
    @Modifying
    @Transactional
    @Query(value = """
                    UPDATE incident_episode
                    SET webhook_end_sent_at = NULL
                    WHERE id = :id AND webhook_end_sent_at IS NOT NULL AND ended_at IS NULL
                    """, nativeQuery = true)
    int clearWebhookEndSent(@Param("id") long id);
}
