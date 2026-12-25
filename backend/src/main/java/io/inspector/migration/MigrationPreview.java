package io.inspector.migration;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.List;
import java.util.Map;

/**
 * The instance-migration pre-check result (P0 re-lock). The core is the Inspector's own static
 * comparison of the two process models. It classifies the instance's active activities, carries
 * the EXACT migration document execute would send, and states its own limits in {@code banner}.
 *
 * <p>On Flowable 8.0+ (capability {@code migrationValidation}, #968) the same document is also
 * sent to the engine's {@code validate-migration} route; the answer rides along in {@code
 * engineMessages}. It is advice only: it never changes {@code executable} and relaxes no rail, and
 * the engine can still reject at execute (upstream #4360). Up to 7.2 there is no such route and
 * the result is exactly what it was before.
 *
 * @param engineValidated true only when the engine's validator answered for THIS document; false
 *     on engines without the route and when the call failed (the banner says which)
 * @param executable true iff no activity carries a BLOCKER_ADVICE finding (i.e. the BFF can
 *     build a complete wire document); advisory warnings and info never block
 * @param activities every active activity, classified (auto-mapped / flagged / warning)
 * @param findings INSTANCE-level typed findings (§14) — properties of the migration as a whole
 *     rather than of one activity. Per-activity findings live on each {@code activities} entry.
 * @param activityStateDigest the token-position fingerprint the operator is approving; execute
 *     echoes it back so a move between preview and execute is refused (decision P0-4)
 * @param restBody the exact migration document execute will POST (server-rebuilt, decision P0-4)
 * @param callActivityChildCount child instances that will NOT be migrated (blast-radius)
 * @param banner the honesty banner — claims an engine check only when {@code engineValidated}
 * @param engineMessages the validator's sentences, verbatim; empty = it reported nothing; {@code
 *     null} (absent on the wire) = not validated, never "no messages"
 */
public record MigrationPreview(
        String engineId,
        String instanceId,
        String fromDefinitionId,
        String fromDefinitionKey,
        int fromVersion,
        String toProcessDefinitionId,
        int toVersion,
        boolean engineValidated,
        boolean executable,
        List<ActivityDiffEntry> activities,
        List<MigrationFinding> findings,
        List<TargetActivity> targetActivities,
        String activityStateDigest,
        int callActivityChildCount,
        String method,
        String enginePath,
        Map<String, Object> restBody,
        String summary,
        String banner,
        @JsonInclude(JsonInclude.Include.NON_NULL) List<String> engineMessages) {

    /** The pre-check without an engine validation (every engine below 8.0). */
    public MigrationPreview(
            String engineId,
            String instanceId,
            String fromDefinitionId,
            String fromDefinitionKey,
            int fromVersion,
            String toProcessDefinitionId,
            int toVersion,
            boolean engineValidated,
            boolean executable,
            List<ActivityDiffEntry> activities,
            List<MigrationFinding> findings,
            List<TargetActivity> targetActivities,
            String activityStateDigest,
            int callActivityChildCount,
            String method,
            String enginePath,
            Map<String, Object> restBody,
            String summary,
            String banner) {
        this(
                engineId,
                instanceId,
                fromDefinitionId,
                fromDefinitionKey,
                fromVersion,
                toProcessDefinitionId,
                toVersion,
                engineValidated,
                executable,
                activities,
                findings,
                targetActivities,
                activityStateDigest,
                callActivityChildCount,
                method,
                enginePath,
                restBody,
                summary,
                banner,
                null);
    }

    /** A flow node in the TARGET version — the options the mapping dropdown offers for a
     * flagged (unmapped) source activity. */
    public record TargetActivity(String id, String name, String type) {}

    public static final String BANNER =
            "Inspector pre-check — this is not a Flowable validation. Flowable's REST API exposes no migration"
                    + " validator, so the result below is the Inspector's own comparison of the two process models"
                    + " (the id, type and nesting of the tokens live in this instance right now) — not the engine's"
                    + " verdict. It can pass mappings the engine will still reject, and it cannot see runtime effects"
                    + " (a re-subscribed timer's due date resets; a parked job's behavior; parallel-join state). The"
                    + " engine's own check runs only when you execute: if it rejects, nothing moves and its exact"
                    + " message is recorded in the audit.";

    /** 8.0+: the validator answered. Still advice — an empty list is not a clearance. */
    public static final String BANNER_ENGINE_VALIDATED =
            "Inspector pre-check, plus Flowable's own migration validator. The result below is the Inspector's"
                    + " comparison of the two process models (the id, type and nesting of the tokens live in this"
                    + " instance right now); this engine version also checked the exact document shown, and its"
                    + " messages are listed with it. Both are advice: neither sees runtime effects (a re-subscribed"
                    + " timer's due date resets; a parked job's behavior; parallel-join state), and the validator is"
                    + " known to pass documents the migrate then rejects (changed multi-instance settings). The"
                    + " binding check runs only when you execute: if the engine rejects, nothing moves and its exact"
                    + " message is recorded in the audit.";

    /** 8.0+, but the validator call failed: the estimate stands alone, and says why. */
    public static final String BANNER_ENGINE_VALIDATION_FAILED =
            "Inspector pre-check — this is not a Flowable validation. This engine version has a migration"
                    + " validator, but the validator did not answer just now, so the result below is only the"
                    + " Inspector's own comparison of the two process models (the id, type and nesting of the tokens"
                    + " live in this instance right now). It can pass mappings the engine will still reject, and it"
                    + " cannot see runtime effects (a re-subscribed timer's due date resets; a parked job's"
                    + " behavior; parallel-join state). Check the mapping again to retry the validator. The engine's"
                    + " own check runs when you execute: if it rejects, nothing moves and its exact message is"
                    + " recorded in the audit.";
}
