package io.inspector.dto;

import java.util.List;
import java.util.Map;

/**
 * GET /api/triage — the Stage 0 landing payload: "what is broken, how much, where" in
 * zero keystrokes (SPEC §4 Stage 0). Aggregation-independent by construction: status
 * counts are query TOTALS (size=1), job lanes come from the M1 health probe, error
 * groups from the dedicated capped failure-lane scans — never the grid-search plan.
 *
 * Served from a short-lived BFF cache (thundering-herd protection); {@code asOf} is the
 * aggregation instant so the UI can render cache age next to Refresh.
 */
public record TriageDashboardResponse(
        String asOf, // ISO-8601 UTC aggregation instant (cache stamp)
        List<EngineDto> engines, // the M1 health strip: version, lanes, alarms
        Map<String, Long> statusCounts, // global ACTIVE/SUSPENDED/COMPLETED, ok-engines only
        Map<String, Map<String, Long>> statusCountsByEngine, // engineId → status → total
        List<ErrorGroup> errorGroups, // sorted by total desc — the triage centerpiece
        Map<String, PerEngineTriage> perEngine,
        // engineId → failures per definition version, from the DEADLETTER scan only (P-34a, #912).
        // An ok engine without failures has an empty list; a failed engine has no entry; null on
        // a dashboard built without it.
        Map<String, List<DefinitionFailure>> definitionFailures) {

    /** A dashboard without the per-definition failures. */
    public TriageDashboardResponse(
            String asOf,
            List<EngineDto> engines,
            Map<String, Long> statusCounts,
            Map<String, Map<String, Long>> statusCountsByEngine,
            List<ErrorGroup> errorGroups,
            Map<String, PerEngineTriage> perEngine) {
        this(asOf, engines, statusCounts, statusCountsByEngine, errorGroups, perEngine, null);
    }

    /**
     * Failed instances of one definition version on one engine: the distinct process instances
     * that hold a dead-letter job (the FAILED status rule), and the create time of the oldest
     * such job (ISO-8601 UTC; null when no job carried a readable stamp). That is when the job
     * was created, not the moment it failed. A capped dead-letter scan makes both a lower bound
     * and is marked by {@code perEngine.dlqScan} ({@code truncated@N}) or {@code
     * perEngine.deadletterTruncated}; the latter alone is not enough, it stays false on engines
     * without the scopeType capability.
     */
    public record DefinitionFailure(String key, int version, long failedInstances, String oldestFailedJobCreated) {}

    /**
     * Per-engine honesty envelope (R-SEM-12): a down engine is an entry with
     * {@code ok=false}, never a failed response; a capped failure scan marks
     * {@code dlqScan="truncated@N"} (N = rows actually scanned) and every count derived
     * from it becomes a labeled lower bound in the UI.
     *
     * <p>{@code outOfScopeDeadletters} = dead-letter jobs the BPMN join EXCLUDES because
     * they belong to another engine sharing flowable-rest's job tables (CMMN, proven live:
     * the process-api DLQ projects such a job as a {@code processInstanceId:null} orphan).
     * Surfaced so the health strip's raw dead-letter lane count reconciles with the
     * process-scoped FAILED count instead of silently disagreeing. {@code null} when the
     * engine cannot be trusted to discriminate scope (pre-6.8, no {@code scopeType}
     * capability — 6.3.1 is CMMN-dead-letter-blind).
     *
     * <p>{@code deadletterTruncated} floors {@code outOfScopeDeadletters}: it is true when
     * the DEADLETTER lane's own scan hit the cap, so the count is a lower bound (further
     * orphans may lie past the cap). This is the DEADLETTER lane's SPECIFIC truncation
     * state — not the unified {@code dlqScan} marker, which OR-conflates all three failure
     * lanes and would floor the count even when only the timer/executable lane truncated.
     */
    public record PerEngineTriage(
            boolean ok, String error, String dlqScan, Integer outOfScopeDeadletters, boolean deadletterTruncated) {}
}
