package io.inspector.action;

import static io.inspector.action.CorrectiveActionService.blankToNull;
import static io.inspector.action.CorrectiveActionService.engineDeleteReason;
import static io.inspector.action.TaskActionTargets.linkType;

import io.inspector.audit.AuditService;
import java.util.Map;

/** Outcome wording per verb, split out of {@link CorrectiveActionService} (issue #839). */
final class ActionDeltaStatements {

    private ActionDeltaStatements() {}

    /** The explicit delta statement for the outcome toast (SPEC §6 tier 0 — never a bare "success"). */
    static String deltaStatement(
            ActionVerb verb, String targetId, ActionRequest request, ActionTarget target, String newJobId) {
        return switch (verb) {
            case RETRY_JOB ->
                "Job " + request.jobId() + " moved back to the executable queue; engine-default retries restored."
                        + " The queue move is reversible; the side effects of the executed job are not.";
            case TRIGGER_TIMER -> "Timer job " + request.jobId() + " fired now and took its normal path.";
            case RESCHEDULE_TIMER ->
                newJobId != null
                        ? "Timer job " + newJobId + " (replacing " + request.jobId() + ") now waits until "
                                + request.dueDate() + " (was "
                                + target.auditPayload().get("dueDate")
                                + "). Reschedule job " + newJobId + " again to undo."
                        : "Timer job " + request.jobId() + " was rescheduled to " + request.dueDate() + " (was "
                                + target.auditPayload().get("dueDate")
                                + "). The engine replaced it, so the job id changed:"
                                + " find the timer on the instance again to undo.";
            case MOVE_TO_HISTORY_JOB -> "Dead-letter job " + request.jobId() + " moved back onto the history queue.";
            case DELETE_JOB ->
                "Job " + request.jobId() + " deleted from the " + request.jobLane()
                        + " lane. The execution may be orphaned.";
            // #117: never assert a job lane move here — suspend/activate touches executable
            // jobs only, a dead-letter job stays dead-lettered, and this path never reads
            // job lanes. State only what the call itself guarantees.
            case SUSPEND -> "Instance " + targetId + " suspended — reversible; Activate resumes it.";
            case ACTIVATE -> "Instance " + targetId + " activated — reversible; Suspend undoes it.";
            case EDIT_VARIABLE -> {
                ActionRequest.VariableEdit edit = request.variable();
                boolean secret = AuditService.isSecretName(edit.name());
                String scope = blankToNull(edit.executionId()) != null
                        ? "step-local variable (execution " + edit.executionId() + ")"
                        : "variable";
                yield capitalize(scope) + " '" + edit.name() + "' changed from "
                        + (secret ? AuditService.REDACTED : target.currentVariableValue()) + " to "
                        + (secret ? AuditService.REDACTED : edit.value()) + ".";
            }
            case COMPLETE_TASK ->
                "Task " + request.taskId() + " completed on the user's behalf with "
                        + (request.variables() == null ? 0 : request.variables().size())
                        + " variable override(s). A forced task never writes its own outputs.";
            case REASSIGN_TASK ->
                "Task " + request.taskId() + " reassigned to '"
                        + request.assignee().strip() + "' (was " + assigneeWas(target)
                        + "). The task stays where it is in the flow.";
            case UNASSIGN_TASK ->
                "Task " + request.taskId() + " returned to its team — assignee cleared (was " + assigneeWas(target)
                        + "); it now falls back to its candidate groups.";
            case CLAIM_TASK ->
                blankToNull(request.assignee()) == null
                        ? "Task " + request.taskId() + " unclaimed."
                        : "Task " + request.taskId() + " claimed by '"
                                + request.assignee().strip() + "'.";
            case DELEGATE_TASK ->
                "Task " + request.taskId() + " delegated to '"
                        + request.assignee().strip() + "'. Resolve hands it back.";
            case RESOLVE_TASK -> "Task " + request.taskId() + " resolved — delegation cleared.";
            case UPDATE_TASK -> "Task " + request.taskId() + " updated: " + changePhrase(target) + ".";
            case ADD_IDENTITY_LINK -> linkPhrase(request, "added on");
            case REMOVE_IDENTITY_LINK -> linkPhrase(request, "removed from");
            case DELETE_TASK -> "Task " + request.taskId() + " deleted — irreversible.";
            case ADD_PARTICIPANT ->
                "Participant '" + request.link().identityId().strip() + "' (" + linkType(request) + ") added.";
            case REMOVE_PARTICIPANT ->
                "Participant '" + request.link().identityId().strip() + "' (" + linkType(request) + ") removed.";
            case DELETE_HISTORY ->
                "Historic instance " + targetId + " deleted. Engine deleteReason is " + engineDeleteReason(request)
                        + ". Irreversible.";
            case DELETE_CASE_HISTORY ->
                "Historic case " + targetId + " deleted. The CMMN route takes no delete reason. Irreversible.";
            case PLAN_ITEM_ACTION ->
                "Plan item " + request.plan().planItemInstanceId() + " "
                        + request.plan().action() + ".";
            case CHANGE_PLAN_ITEM ->
                "Plan item definition " + request.plan().definitionId() + " set to "
                        + request.plan().action() + ". This is not an engine dry-run; the call already ran.";
            case TERMINATE_CASE ->
                "Case " + targetId + " terminated. The engine route stores no delete reason. Irreversible.";
            case DELETE_CASE ->
                "Case " + targetId
                        + " deleted, including its history. The engine route stores no delete reason. Irreversible.";
            case MIGRATE_CASE ->
                "Case " + targetId + " migrated to case definition " + request.toCaseDefinitionId() + ". Irreversible.";
            case EDIT_CASE_VARIABLE ->
                "Case variable '" + request.variable().name() + "' updated. The old value is in the audit row.";
            case UNSTICK_EVENT ->
                capitalize(request.event().type()) + " delivered to execution " + request.executionId()
                        + " — the wait is over.";
            case TERMINATE_DELETE -> "Instance " + targetId + " terminated and deleted — irreversible.";
            case DELETE_DEADLETTER ->
                "cmmn".equals(target.auditPayload().get("scope"))
                        ? "Dead-letter job " + request.jobId() + " deleted. The plan item is orphaned — the case"
                                + " cannot continue past this step on its own. Rescue is change-plan-item."
                        : "Dead-letter job " + request.jobId() + " deleted. The execution is orphaned — the only"
                                + " rescue afterwards is change-state.";
            case SUSPEND_DEFINITION ->
                "Definition " + targetId + " suspended — new instances are blocked"
                        + (Boolean.TRUE.equals(request.includeProcessInstances())
                                ? ", running instances suspended too."
                                : "; running instances continue.")
                        + schedulePhrase(request);
            case ACTIVATE_DEFINITION -> "Definition " + targetId + " activated again." + schedulePhrase(request);
        };
    }

    private static String linkPhrase(ActionRequest request, String verb) {
        ActionRequest.IdentityLink link = request.link();
        String type =
                blankToNull(link.type()) == null ? "candidate" : link.type().strip();
        return "Identity link " + type + " " + link.family() + " '"
                + link.identityId().strip() + "' " + verb + " task " + request.taskId() + ".";
    }

    private static String changePhrase(ActionTarget target) {
        Object raw = target.auditPayload().get("changes");
        if (!(raw instanceof Map<?, ?> changes) || changes.isEmpty()) {
            return "no fields";
        }
        StringBuilder phrase = new StringBuilder();
        for (Map.Entry<?, ?> entry : changes.entrySet()) {
            if (phrase.length() > 0) {
                phrase.append(", ");
            }
            Object pair = entry.getValue();
            Object oldValue = pair instanceof Map<?, ?> map ? map.get("old") : null;
            Object newValue = pair instanceof Map<?, ?> map ? map.get("new") : null;
            phrase.append(entry.getKey())
                    .append(' ')
                    .append(oldValue)
                    .append(" → ")
                    .append(newValue);
        }
        return phrase.toString();
    }

    /** Old-assignee phrasing for the outcome toast — the server-fresh value captured at restatement. */
    private static String assigneeWas(ActionTarget target) {
        Object old = target.auditPayload().get("oldAssignee");
        return old != null ? "'" + old + "'" : "unassigned";
    }

    private static String schedulePhrase(ActionRequest request) {
        String at = blankToNull(request.effectiveAt());
        return at == null ? "" : " Scheduled for " + at + ".";
    }

    private static String capitalize(String value) {
        return value.isEmpty() ? value : Character.toUpperCase(value.charAt(0)) + value.substring(1);
    }
}
