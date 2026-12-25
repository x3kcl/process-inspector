package io.inspector.migration;

import com.fasterxml.jackson.annotation.JsonIgnore;
import io.inspector.surgery.BpmnStructure.LoopCharacteristics;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;

/**
 * One typed annotation on the migration pre-flight estimate (INSTANCE-MIGRATION.md §14, issue
 * #349/#355) — the citable replacement for the ad-hoc {@code bffWarnings} string list.
 *
 * <p><b>The governing restraint (§14.0):</b> a finding is never a prediction of the engine's
 * verdict. Every predicate is computed ONLY from data the preview already fetches — the two
 * parsed {@link io.inspector.surgery.BpmnStructure} model reads and the instance's active
 * execution list (P14-A: zero new engine calls) — and the vocabulary is FROZEN at the nine
 * codes below. Eight further candidate checks were considered and DROPPED in §14.5; that list
 * is a ceiling, not a backlog.
 *
 * <p><b>Advisory only (§14.6):</b> no finding — green, amber or red — moves a tier-3 rail. The
 * pre-check refuses on exactly two grounds, neither an outcome prediction
 * ({@link Severity#BLOCKER_ADVICE}): document-construction impossibility (nothing sendable for a
 * token), and the one MEASURED destruction the engine reports as success
 * ({@link Code#SCOPE_COLLAPSE_TOKEN_LOSS}, §14.11).
 *
 * @param code the frozen vocabulary entry
 * @param severity what the operator should do about it
 * @param activityId the source activity the finding is about, or {@code null} for an
 *     instance-level finding (only {@link Code#BOUNDARY_CLOCK_RESET})
 * @param detail human-readable wording that states what the estimate compared, what the engine
 *     does about it, and what nobody can see over REST (§14.4)
 */
public record MigrationFinding(Code code, Severity severity, String activityId, String detail) {

    /**
     * The findings-vocabulary generation, recorded in every {@code migrate-instance/v2} audit
     * payload (§14.8) so a historical row can be read under the vocabulary that produced it.
     * Bump on ANY vocabulary semantics change — code additions, code renames, <b>and severity
     * reassignments of an existing code</b>.
     *
     * <p><b>v2 (§14.11):</b> added {@link Code#SCOPE_COLLAPSE_TOKEN_LOSS} and narrowed
     * {@link Code#ACTIVE_SCOPE_REMOVED} to the single-token case that was actually calibrated.
     *
     * <p><b>v3 (§14.13, #970):</b> added {@link Code#MULTI_INSTANCE_CHANGED}.
     */
    public static final int TAXONOMY_VERSION = 3;

    public enum Severity {
        /**
         * Execute refuses 422 — the Inspector will not send this migration. Two disjoint grounds,
         * neither of them a prediction of the engine's verdict (§14.0 P14-D):
         *
         * <ol>
         *   <li><b>Nothing sendable</b> — a token-holding activity has no counterpart id and no
         *       operator mapping, so no wire document can be built at all
         *       ({@link Code#UNMAPPED_ACTIVE_ACTIVITY}).
         *   <li><b>Measured, unreportable destruction</b> — the engine returns 200 and destroys
         *       live tokens silently, so decision 10's atomic-rejection backstop is structurally
         *       absent ({@link Code#SCOPE_COLLAPSE_TOKEN_LOSS}, §14.11).
         * </ol>
         */
        BLOCKER_ADVICE,
        /** Migrates; the operator should look first. Never blocks. */
        WARNING,
        /** A factual consequence of migrating this instance. Never blocks. */
        INFO
    }

    /** The nine proven-computable codes locked by §14.3/§14.11/§14.13. Nothing else may be added here without a design change and a {@link #TAXONOMY_VERSION} bump. */
    public enum Code {
        /** A leaf token with no counterpart id and no operator mapping — nothing is sendable. */
        UNMAPPED_ACTIVE_ACTIVITY,
        /**
         * An active scope container is gone from the target and holds AT MOST ONE live token —
         * the shape live calibration actually measured: that one token re-homes outward.
         */
        ACTIVE_SCOPE_REMOVED,
        /**
         * An active scope container is gone from the target and holds <b>two or more</b> live
         * tokens. Measured: the engine keeps exactly ONE and ends the rest silently (HTTP 200, no
         * error, no delete reason, no job) — see §14.11 [M10]. BLOCKER: the collapse destroys
         * live work and decision 10's atomic-rejection backstop cannot fire on a 200.
         */
        SCOPE_COLLAPSE_TOKEN_LOSS,
        /** A token maps by id, but a scope on its source nesting path is gone from the target. */
        ACTIVE_IN_REMOVED_SCOPE,
        /** Same id and type, moved between scopes that BOTH still exist in the target. */
        NESTING_PATH_CHANGED,
        /** Same id, different element type — the loud silent-corruption class (decision P0-5). */
        TYPE_CHANGED_SAME_ID,
        /** An active boundary event is gone from the target; its protection disappears silently. */
        BOUNDARY_SUBSCRIPTION_REMOVED,
        /** Boundary events are re-subscribed at migrate; a timer's clock MAY restart. */
        BOUNDARY_CLOCK_RESET,
        /**
         * A mapped activity is multi-instance in only one version, or its sequential flag or loop
         * cardinality differs (§14.13, #970). Measured on 6.8, 7.1, 7.2 and 8.0; WARNING, never a
         * blocker.
         */
        MULTI_INSTANCE_CHANGED
    }

    /** Internal severity predicates — {@code severity} is the wire contract, not these. */
    @JsonIgnore
    public boolean isBlockerAdvice() {
        return severity == Severity.BLOCKER_ADVICE;
    }

    @JsonIgnore
    public boolean isWarning() {
        return severity == Severity.WARNING;
    }

    /** The audit-payload projection (§14.8 {@code bffFindings} entry shape) — a plain map so
     * {@code AuditService}'s redaction and jsonb key-canonicalization walk it like any other
     * nested payload node. */
    public Map<String, Object> toAuditEntry() {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("code", code.name());
        map.put("severity", severity.name());
        map.put("activityId", activityId);
        map.put("detail", detail);
        return map;
    }

    /* ------------------------------- the locked wording (§14.4) ------------------------------- */

    /**
     * The shared honesty suffix carried by the two blocker→warning downgrades: they were
     * calibrated live on flowable-rest 6.8.0 AND 7.1.0 only; 6.5–6.7 are not in the harness
     * (§14.2). The residual is stated, never hidden, and the engine's atomic apply-time
     * rejection remains the backstop (re-lock decision 10).
     */
    private static final String CALIBRATION_RESIDUAL = " Accepted without a mapping by the engines we calibrated"
            + " (Flowable 6.8 and 7.1); your engine may still reject at execute — atomically, with its exact"
            + " message shown here.";

    static MigrationFinding unmappedActiveActivity(String activityId) {
        return new MigrationFinding(
                Code.UNMAPPED_ACTIVE_ACTIVITY,
                Severity.BLOCKER_ADVICE,
                activityId,
                "The Inspector cannot build a migration instruction for this activity — there is nothing to send."
                        + " The engine is known to reject documents missing it. Pick a target mapping.");
    }

    /**
     * The measured collapse behavior, stated once and shared by both scope findings (§14.11).
     * The pre-#355 wording ("its tokens re-home outward", plural) was affirmatively WRONG: live
     * re-calibration on 6.8.0 and 7.1.0 showed exactly ONE survivor and no trace of the rest.
     */
    private static final String COLLAPSE_CALIBRATION = " Live calibration observed exactly ONE token surviving a"
            + " scope collapse — additional concurrent tokens inside the scope are ended silently by the engine"
            + " (HTTP 200, no error, no delete reason, no job).";

    static MigrationFinding activeScopeRemoved(String activityId, long liveTokensInside) {
        return new MigrationFinding(
                Code.ACTIVE_SCOPE_REMOVED,
                Severity.WARNING,
                activityId,
                "This subprocess scope holds live state and no activity with id '" + activityId + "' exists in the"
                        + " target version — the enclosing region dissolves and its single live token re-homes"
                        + " outward." + COLLAPSE_CALIBRATION + " " + liveTokensInside
                        + " live token(s) are inside this scope right now, so no token is destroyed by the collapse."
                        + CALIBRATION_RESIDUAL
                        + " Scope-local variables and event subscriptions of the removed scope have no target scope"
                        + " — the estimate does not read execution-local variables and cannot know what state is"
                        + " lost.");
    }

    /**
     * The lossy sub-case of a scope collapse — the one finding in this vocabulary that is a
     * BLOCKER on measured DESTRUCTION rather than on document-construction impossibility. The
     * engine returns 200 and reports success, so re-lock decision 10's atomic-rejection backstop
     * is structurally absent here: refusing in the BFF is the only place the loss can be caught.
     */
    static MigrationFinding scopeCollapseTokenLoss(String activityId, long liveTokensInside) {
        return new MigrationFinding(
                Code.SCOPE_COLLAPSE_TOKEN_LOSS,
                Severity.BLOCKER_ADVICE,
                activityId,
                "Migrating would DESTROY live work. The subprocess scope '" + activityId + "' is gone from the target"
                        + " version and " + liveTokensInside + " live tokens are inside it — the engine will keep 1."
                        + COLLAPSE_CALIBRATION
                        + " The migrate call still returns HTTP 200 and reports success, so nothing downstream can"
                        + " catch this: a parallel join left waiting for a branch that no longer exists parks the"
                        + " instance forever. Supplying a target mapping does not help — it only changes which token"
                        + " survives. The Inspector refuses to send it. Migrate this instance before its branches"
                        + " fork, or deploy a target version that keeps '" + activityId + "'.");
    }

    static MigrationFinding activeInRemovedScope(String activityId, String removedScopeId) {
        return new MigrationFinding(
                Code.ACTIVE_IN_REMOVED_SCOPE,
                Severity.WARNING,
                activityId,
                "Keeps its id, but the subprocess scope '" + removedScopeId + "' that contains it in the current"
                        + " version is gone from the target — the position is preserved, the containing state is"
                        + " not." + CALIBRATION_RESIDUAL
                        + " Scope-local variables and event subscriptions of the removed scope have no target scope"
                        + " — the estimate does not read execution-local variables and cannot know what state is"
                        + " lost.");
    }

    static MigrationFinding nestingPathChanged(String activityId, Object sourcePath, Object targetPath) {
        return new MigrationFinding(
                Code.NESTING_PATH_CHANGED,
                Severity.WARNING,
                activityId,
                "Keeps its id and type but moved between subprocess scopes (" + sourcePath + " → " + targetPath
                        + "); every scope it leaves still exists in the target. Auto-map accepts it; variable"
                        + " scoping and event context may differ — the estimate compares nesting structure only,"
                        + " never the variables actually held.");
    }

    static MigrationFinding typeChangedSameId(String activityId, String fromType, String toType) {
        return new MigrationFinding(
                Code.TYPE_CHANGED_SAME_ID,
                Severity.WARNING,
                activityId,
                "Keeps its id but changed type (" + fromType + " → " + toType + "). The engine returns success and"
                        + " the new implementation can execute IMMEDIATELY as part of the migrate call — a"
                        + " synchronous service task in this position ran its instance to completion during the"
                        + " migrate in live calibration. Verify the new behavior is intended NOW, not later."
                        + " Neither the Inspector nor Flowable flags this as an error.");
    }

    static MigrationFinding boundarySubscriptionRemoved(String activityId) {
        return new MigrationFinding(
                Code.BOUNDARY_SUBSCRIPTION_REMOVED,
                Severity.WARNING,
                activityId,
                "This boundary event is subscribed right now and no activity with id '" + activityId + "' exists in"
                        + " the target version — the deadline/compensation protection it provided disappears at"
                        + " migrate, with no error anywhere." + CALIBRATION_RESIDUAL);
    }

    static MigrationFinding boundaryClockReset() {
        return new MigrationFinding(
                Code.BOUNDARY_CLOCK_RESET,
                Severity.INFO,
                null,
                "This instance has live boundary-event subscriptions. Boundary events are re-subscribed at migrate"
                        + " even when the model is unchanged, so a timer's clock MAY restart from the migrate call"
                        + " — live calibration saw a 72h timer with 2 minutes elapsed restart at 72h on Flowable"
                        + " 6.8, while 7.1 preserved the original due date. The estimate cannot know which behavior"
                        + " your engine exhibits, and it does not parse event definitions, so it cannot tell timer"
                        + " boundary events from message or signal ones — this is stated for all of them.");
    }

    /**
     * §14.13 (#970). Hand-calibrated on flowable-rest 6.8.0, 7.1.0, 7.2.0 and 8.0.0, every case
     * several times on a warm engine: a changed or removed multi-instance setup under a live run
     * fails with a foreign-key error (upstream flowable-engine #4360) on 7.x/8.0, atomically and
     * every time. 6.8.0 answers the same migrate differently from one attempt to the next: either
     * the same atomic error, or it accepts and re-creates the run from the target model. Adding
     * multi-instance is accepted everywhere and turns the one token into a whole run. The 8.0
     * validator reports none of this.
     */
    static MigrationFinding multiInstanceChanged(
            String activityId, Optional<LoopCharacteristics> from, Optional<LoopCharacteristics> to) {
        String compared = "The multi-instance setup of this activity differs between the versions (" + describe(from)
                + " → " + describe(to) + ").";
        String consequence = from.isEmpty()
                ? " The engines we calibrated (Flowable 6.8, 7.1, 7.2 and 8.0) accept this, and the one live token"
                        + " becomes a full multi-instance run at migrate: one open task became three in"
                        + " calibration. Verify that is intended."
                : " Flowable 7.1, 7.2 and 8.0 reject such a change at execute with a foreign-key error (upstream"
                        + " flowable-engine #4360) — atomically, the instance stays as it is. Flowable 6.8 is not"
                        + " predictable here: in calibration the same migrate was sometimes rejected the same way and"
                        + " sometimes ACCEPTED, and when accepted the engine re-created the run from the target model"
                        + " and silently changed the number of open tasks (three became one for a changed sequential"
                        + " flag, five for a changed cardinality, one plain task for a removed setup); work already"
                        + " done in the current run is not carried over.";
        return new MigrationFinding(
                Code.MULTI_INSTANCE_CHANGED,
                Severity.WARNING,
                activityId,
                compared + consequence
                        + " Flowable's own validator (8.0) does not report this. The estimate compares the"
                        + " sequential flag and the loop cardinality only; a changed collection or completion"
                        + " condition made no difference on 7.1, 7.2 and 8.0 and is not compared.");
    }

    private static String describe(Optional<LoopCharacteristics> loop) {
        return loop.map(l -> (l.sequential() ? "sequential" : "parallel")
                        + (l.loopCardinality() != null ? ", cardinality " + l.loopCardinality() : ", by collection"))
                .orElse("not multi-instance");
    }
}
