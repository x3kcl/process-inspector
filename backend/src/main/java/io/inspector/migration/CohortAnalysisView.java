package io.inspector.migration;

import io.inspector.migration.CohortFindingAggregator.ActivityAggregate;
import io.inspector.migration.CohortFindingAggregator.BlockedInstance;
import io.inspector.migration.CohortFindingAggregator.EngineMessageGroup;
import io.inspector.migration.CohortFindingAggregator.InstanceRow;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * A stored cohort analysis (#495). {@code banner} is the estimate's honesty line. Blocker
 * instance ids are absent from {@code executableIds}. {@code instances} is one page of the drill.
 *
 * <p>{@code engineValidatedCount} of {@code instanceTotal} instances were also checked by the
 * engine's own validator (Flowable 8.0+, #969); {@code engineMessages} groups what it said. Both
 * are advice. On an engine without the validator the count is 0, which means "not validated",
 * never "no problems".
 */
public record CohortAnalysisView(
        UUID id,
        String engineId,
        String status,
        String sourceDefinitionId,
        String targetDefinitionId,
        int taxonomyVersion,
        CohortPreviewRequest filter,
        Map<String, Integer> codeCounts,
        List<String> sampleInstanceIds,
        int blockerCount,
        int warningCount,
        int cleanCount,
        List<ActivityAggregate> byActivity,
        List<BlockedInstance> blockers,
        List<String> executableIds,
        List<InstanceRow> instances,
        int page,
        int size,
        int instanceTotal,
        long cohortTotal,
        boolean lowerBound,
        String boundLabel,
        String failure,
        String banner,
        int engineValidatedCount,
        List<EngineMessageGroup> engineMessages) {

    public static final String BANNER = "Inspector estimate — the engine is the only ground truth at execute";
}
