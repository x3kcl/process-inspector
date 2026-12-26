package io.inspector.bulk;

import io.inspector.dto.SearchRequest;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** Wire shapes of the M5 bulk surface (SPEC §7) — grouped like the entity pair they mirror. */
public final class BulkDtos {

    private BulkDtos() {}

    /** One selected grid row: composite target (+ explicit dead-letter job for retry verbs). */
    public record BulkTarget(String engineId, String instanceId, String jobId) {}

    /**
     * The submit envelope. {@code continuedFrom} names the INTERRUPTED/partial job this
     * one re-scopes ("continue as new job", SPEC §7 — no automatic resume, ever).
     */
    public record BulkSubmitRequest(
            String verb, String reason, String ticketId, UUID continuedFrom, List<BulkTarget> items, String assignee) {
        public BulkSubmitRequest(
                String verb, String reason, String ticketId, UUID continuedFrom, List<BulkTarget> items) {
            this(verb, reason, ticketId, continuedFrom, items, null);
        }
    }

    /**
     * The triage-landing group retry (v1.x #1, SPEC §7): the browser sends the error-class
     * COORDINATES, never a member list — the BFF re-resolves the FAILED members server-side
     * from the same capped signature scan the triage cards are built on. {@code algoVersion}
     * pins the normalizer generation the card was rendered with (a hash from an older
     * algorithm must refuse, not silently match nothing). {@code engineId} narrows to one
     * engine's row on the card; null = every engine the group spans. {@code definitionVersion}
     * narrows to one deployed version (the per-version "Retry group" button); null = every
     * deployed version of {@code processDefinitionKey} (#105 remainder, the whole-class door).
     */
    public record BulkErrorClassRequest(
            String signatureHash,
            Integer algoVersion,
            String processDefinitionKey,
            Integer definitionVersion,
            String engineId,
            String reason,
            String ticketId) {}

    /**
     * The select-all-matching-filter bulk (v1.x #2, SPEC §7): the browser sends the SEARCH
     * CRITERIA it is looking at, never a resolved ID list — server-side re-resolution is
     * binding. The BFF re-runs the M2a plan exhaustively at execution time, records the
     * resolved composite IDs in the envelope audit row, then dispatches. {@code reason} is
     * mandatory: the operator never enumerated these instances.
     */
    public record BulkFilterRequest(SearchRequest criteria, String verb, String reason, String ticketId) {}

    /**
     * Tier-4 destructive-bulk wizard (SPEC §6/§7, issue #100): the same "criteria are binding,
     * never a resolved ID list" doctrine as {@link BulkFilterRequest}, plus the operator's typed
     * scope attestation. {@code confirmedCount} is REQUIRED once the resolved scope touches a
     * PROD engine (mirrors the single-target typed-business-key rule, SPEC §6 tier 3) — checked
     * against a FRESH re-resolution at submit, never the preview's snapshot.
     */
    /**
     * Delete completed history. {@code scope} is {@code bpmn} or {@code cmmn}. {@code finishedBefore}
     * is mandatory. {@code definitionKey} is mandatory when the scope touches a prod engine.
     */
    public record HistoryDeleteRequest(
            String scope,
            List<String> engineIds,
            String definitionKey,
            Integer definitionVersion,
            String businessKey,
            String finishedBefore,
            String reason,
            String ticketId,
            Integer confirmedCount,
            Boolean businessKeyPrefix) {}

    /**
     * What a history delete would remove (#993). {@code prodInScope} drives the guards (typed count,
     * definition key) and stays true with zero production matches, because the scope is resolved again
     * at submit; {@code prodMatched} says whether a production engine loses data now. {@code perEngine}
     * lists every engine in scope, also those without a match. With {@code capped} the read stopped
     * early: {@code count} and {@code perEngine} are lower bounds, and a zero or a false
     * {@code prodMatched} does not prove that there is no match. {@code sample} is the first rows only.
     */
    public record HistoryPreview(
            long count,
            boolean capped,
            boolean prodInScope,
            List<String> sampleIds,
            boolean prodMatched,
            List<HistoryEngineCount> perEngine,
            List<HistorySample> sample) {}

    /** {@code environment} is {@code dev}, {@code test} or {@code prod}. */
    public record HistoryEngineCount(String engineId, String engineName, String environment, long count) {}

    public record HistorySample(String engineId, String instanceId, String businessKey) {}

    /**
     * Cohort migration (#496): COMPLETED analyses, never an instance list — the BFF takes each
     * analysis's executable set (blockers removed) and its stored per-instance CAS digests.
     * {@code confirmedCount} is required once any analysis engine is prod.
     */
    public record BulkMigrateRequest(List<UUID> analysisIds, String reason, String ticketId, Integer confirmedCount) {}

    /**
     * Hierarchy migration (#497): a stored plan, never an instance list. The BFF takes the plan's
     * configured groups and their analyses. {@code confirmedCount} is the executable instance
     * count, required once the plan's engine is prod.
     */
    public record BulkMigrateHierarchyRequest(UUID planId, String reason, String ticketId, Integer confirmedCount) {}

    public record BulkDestructiveRequest(
            SearchRequest criteria, String verb, String reason, String ticketId, Integer confirmedCount) {}

    /**
     * The destructive-bulk wizard's scope-enumeration step (SPEC §6 tier 4: "count, per-engine
     * split, expandable list") — read-only, re-run server-fresh at submit, never trusted from an
     * earlier preview (same re-plan-server-fresh doctrine as migrate/change-state preview).
     * {@code sampleRows} is capped for display; {@code capped} says so honestly.
     */
    public record BulkDestructivePreview(
            long count,
            Map<String, Long> perEngineCounts,
            List<io.inspector.dto.ProcessInstanceRow> sampleRows,
            boolean capped,
            boolean prodInScope) {}

    public record BulkItemDto(
            int ordinal,
            String engineId,
            String instanceId,
            String jobRef,
            String state,
            String detail,
            UUID auditId,
            Instant finishedAt,
            Integer level,
            String parentInstanceId) {

        static BulkItemDto of(BulkJobItem item) {
            return new BulkItemDto(
                    item.getOrdinal(),
                    item.getEngineId(),
                    item.getInstanceId(),
                    item.getJobRef(),
                    item.getState().name(),
                    item.getDetail(),
                    item.getAuditId(),
                    item.getFinishedAt(),
                    item.getLevel(),
                    item.getParentInstanceId());
        }
    }

    /**
     * The job readout: {@code tallies} is the aggregate "N of M dispatched ·
     * ok/failed/skipped/unknown" line's data (R-SEM-11); {@code items} ships on the
     * detail read only. {@code scopeKind}/{@code scopeLabel} (usability fix E1) are the
     * scope-provenance descriptor threaded from whichever of the three submit doors
     * (ticked selection / error-class group / filter) produced the job.
     *
     * <p>{@code totalItems} is derived from the {@code items} list passed to {@link #of} — NOT
     * carried over from {@link BulkJob#getTotalItems}. Under S2 (R-SAFE-17) scope-filtered reads
     * (issue #296) {@code items} is already narrowed to the caller's readable engines by {@code
     * BulkJobService}, so this recomputes the honest visible total for a partially-in-scope job
     * (the {@code TriageScopeProjector}/{@code LeakViewScopeProjector} "recompute from survivors"
     * doctrine) — never leaking the existence of items on engines outside the caller's scope via
     * a fleet-wide count. Unscoped reads pass the FULL item list, so this is a no-op there (every
     * item is submitted 1:1 with the job's total by construction).
     */
    public record BulkJobDto(
            UUID id,
            String verb,
            String state,
            String submittedBy,
            Instant submittedAt,
            Instant finishedAt,
            String reason,
            String ticketId,
            UUID continuedFrom,
            int totalItems,
            String scopeKind,
            String scopeLabel,
            Map<String, Long> tallies,
            List<BulkItemDto> items) {

        static BulkJobDto of(BulkJob job, List<BulkJobItem> items, boolean includeItems) {
            Map<String, Long> tallies = new java.util.LinkedHashMap<>();
            for (BulkJobItem item : items) {
                tallies.merge(item.getState().name(), 1L, Long::sum);
            }
            return new BulkJobDto(
                    job.getId(),
                    job.getVerb(),
                    job.getState().name(),
                    job.getSubmittedBy(),
                    job.getSubmittedAt(),
                    job.getFinishedAt(),
                    job.getReason(),
                    job.getTicketId(),
                    job.getContinuedFrom(),
                    items.size(),
                    job.getScopeKind().name(),
                    job.getScopeLabel(),
                    tallies,
                    includeItems ? items.stream().map(BulkItemDto::of).toList() : null);
        }
    }
}
