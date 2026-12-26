package io.inspector.triage;

import java.time.Instant;
import java.util.List;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

/**
 * The acknowledgment store's read/write path. Two access patterns only: the render-time
 * join reads the WHOLE table (bounded by the count of distinct acknowledged signatures —
 * a human-curated set, never data-sized) and the ack/unack doors read one signature's
 * slice rows. No caching: the triage engine cache stays engine-data-only by design
 * (R-BAU-01 — ack state joins at render time so an ack/unack is visible on the very next
 * dashboard read, without busting the 20s engine aggregation).
 */
public interface ErrorGroupAckRepository extends JpaRepository<ErrorGroupAck, Long> {

    List<ErrorGroupAck> findBySignatureHashAndAlgoVersion(String signatureHash, int algoVersion);

    /* ---------- incident webhook sent-marker (V31, P-71c) ---------- */

    /** The slice rows of every acknowledgement whose GREW event was not sent yet, oldest first. */
    @Query(value = "SELECT * FROM error_group_ack WHERE webhook_grew_sent_at IS NULL ORDER BY id", nativeQuery = true)
    List<ErrorGroupAck> findWebhookGrewUnsent();

    /** Stamps the given slice rows once; returns how many were stamped now (a stamp never moves). */
    @Modifying
    @Transactional
    @Query(value = """
                    UPDATE error_group_ack
                    SET webhook_grew_sent_at = :at
                    WHERE id IN (:ids) AND webhook_grew_sent_at IS NULL
                    """, nativeQuery = true)
    int markWebhookGrewSent(@Param("ids") List<Long> ids, @Param("at") Instant at);
}
