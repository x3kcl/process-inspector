package io.inspector.migration;

import io.inspector.client.MigrationDocument;
import io.inspector.config.InspectorProperties.EngineConfig;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The server-fresh migration plan {@link MigrationService} builds for preview and execute alike:
 * the pinned source and target, the classified active activities, and everything derived from
 * them (the wire document, the summary, the audit payload). Moved out of MigrationService
 * unchanged to keep that class under the 800-line limit (#475).
 */
record MigrationPlan(
        EngineConfig engine,
        String instanceId,
        String fromDefinitionId,
        String fromKey,
        int fromVersion,
        String businessKey,
        ResolvedTarget target,
        List<MigrationMapping> overrides,
        List<ActivityDiffEntry> activities,
        List<MigrationPreview.TargetActivity> targetActivities,
        String activityStateDigest,
        int childCount) {

    /** The operator's target selector resolved to a concrete, pinned definition. */
    record ResolvedTarget(String definitionId, int version) {}

    /** Instance-level typed findings (§14.8) — today only BOUNDARY_CLOCK_RESET. */
    List<MigrationFinding> instanceFindings() {
        return MigrationDiff.instanceFindings(activities);
    }

    /** Per-activity findings first (sorted-id order), then the instance-level ones. */
    List<MigrationFinding> allFindings() {
        List<MigrationFinding> all = new ArrayList<>();
        activities.forEach(a -> all.addAll(a.findings()));
        all.addAll(instanceFindings());
        return all;
    }

    boolean executable() {
        return activities.stream().noneMatch(ActivityDiffEntry::isBlocker);
    }

    /** Source activity ids carrying a given finding code, in the diff's stable sorted order. */
    List<String> idsWithFinding(MigrationFinding.Code code) {
        return activities.stream()
                .filter(a -> a.findings().stream().anyMatch(f -> f.code() == code))
                .map(ActivityDiffEntry::fromActivityId)
                .toList();
    }

    Map<String, Object> restBody() {
        return MigrationMapping.restBody(target.definitionId(), overrides);
    }

    /** The typed body the engine receives — the same document as {@link #restBody()}. */
    MigrationDocument document() {
        return MigrationMapping.document(target.definitionId(), overrides);
    }

    String summary() {
        List<String> unmapped = idsWithFinding(MigrationFinding.Code.UNMAPPED_ACTIVE_ACTIVITY);
        List<String> lossyScopes = idsWithFinding(MigrationFinding.Code.SCOPE_COLLAPSE_TOKEN_LOSS);
        long warnings = activities.stream().filter(ActivityDiffEntry::isWarning).count();
        StringBuilder sb = new StringBuilder("Migrate this instance from v")
                .append(fromVersion)
                .append(" to v")
                .append(target.version())
                .append(". ");
        if (executable()) {
            sb.append("All ").append(activities.size()).append(" active activit(ies) map.");
        } else {
            if (!unmapped.isEmpty()) {
                sb.append(unmapped.size())
                        .append(" active activit(ies) can't be auto-mapped — pick a target for each.");
            }
            if (!lossyScopes.isEmpty()) {
                // Distinct copy: a mapping is NOT the remedy here, so never tell the operator
                // to pick one (§14.11).
                if (!unmapped.isEmpty()) {
                    sb.append(" ");
                }
                sb.append(lossyScopes.size())
                        .append(" subprocess scope(s) would collapse with more than one live token inside —")
                        .append(" migrating would silently destroy live work, and no mapping can prevent it.");
            }
        }
        if (warnings > 0) {
            sb.append(" ").append(warnings).append(" advisory warning(s).");
        }
        if (childCount > 0) {
            sb.append(" ")
                    .append(childCount)
                    .append(" child instance(s) are NOT migrated (they keep their own definition).");
        }
        return sb.toString();
    }

    String deltaStatement(String observedDefinitionId) {
        return "Instance " + instanceId + " migrated from v" + fromVersion + " to v" + target.version()
                + " (now on "
                + observedDefinitionId + ")."
                + (childCount > 0 ? " " + childCount + " child instance(s) kept their own definition." : "")
                + " IRREVERSIBLE — migrating back is a fresh forward migration to the old version, not an undo;"
                + " work executed under the new version stands.";
    }

    /**
     * The R-AUD-02 per-verb versioned payload. <b>v2</b> (INSTANCE-MIGRATION.md §14.8):
     * {@code bffWarnings} — an ad-hoc {@code "id (STATUS)"} string list — is REPLACED by the
     * typed {@code bffFindings} plus {@code taxonomyVersion}. A replaced/retyped key bumps the
     * schema string; audit readers discriminate on {@code schema} and render v1 rows as before.
     * {@code engineValidated:false} is constant: execute never calls the engine's validator (the 8.0+
     * pre-check does, as advice, #968), and no finding ever implies the engine
     * checked anything.
     *
     * <p>A {@code BLOCKER_ADVICE} finding can never appear in a successful execute row (execute
     * refuses 422 while any is unresolved); warnings and info CAN, including for the two cases
     * §14 downgraded, which previously could not reach execute at all.
     */
    Map<String, Object> auditPayload() {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("schema", MigrationService.MIGRATE_ACTION + "/v2");
        payload.put("engineValidated", false); // execute does not validate (P0-6, #968)
        payload.put("fromProcessDefinitionId", fromDefinitionId);
        payload.put("toProcessDefinitionId", target.definitionId());
        payload.put("toProcessDefinitionKey", fromKey);
        payload.put("toProcessDefinitionVersion", target.version());
        payload.put("activityMappings", restBody().get("activityMappings"));
        payload.put("bffAutoMapped", idsWithStatus(ActivityDiffEntry.Status.AUTO_MAPPED));
        payload.put("bffMappedByOverride", idsWithStatus(ActivityDiffEntry.Status.MAPPED_BY_OVERRIDE));
        payload.put(
                "bffFindings",
                allFindings().stream().map(MigrationFinding::toAuditEntry).toList());
        payload.put("taxonomyVersion", MigrationFinding.TAXONOMY_VERSION);
        payload.put("activityStateDigest", activityStateDigest);
        payload.put(
                "activeActivities",
                activities.stream().map(ActivityDiffEntry::fromActivityId).toList());
        payload.put("childExecutionsUnaffected", childCount);
        payload.put("businessKey", businessKey);
        payload.put("endpoint", "POST /runtime/process-instances/" + instanceId + "/migrate");
        payload.put("restBody", restBody());
        payload.put("reversibility", "IRREVERSIBLE");
        return payload;
    }

    private List<String> idsWithStatus(ActivityDiffEntry.Status status) {
        return activities.stream()
                .filter(a -> a.status() == status)
                .map(ActivityDiffEntry::fromActivityId)
                .toList();
    }
}
