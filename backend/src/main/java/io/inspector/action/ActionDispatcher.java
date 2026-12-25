package io.inspector.action;

import static io.inspector.action.CaseActionTargets.notOnProcess;
import static io.inspector.action.CaseActionTargets.planAction;
import static io.inspector.action.CorrectiveActionService.blankToNull;
import static io.inspector.action.CorrectiveActionService.engineDeleteReason;
import static io.inspector.action.CorrectiveActionService.required;
import static io.inspector.action.InstanceActionTargets.deleteLane;
import static io.inspector.action.InstanceActionTargets.normalizedEffectiveAt;
import static io.inspector.action.TaskActionTargets.linkType;
import static io.inspector.action.TaskActionTargets.taskWriteBody;

import io.inspector.client.CaseMigrationDocument;
import io.inspector.client.CaseMigrationRoute;
import io.inspector.client.CmmnApiClient;
import io.inspector.client.ExecutionActionRequest;
import io.inspector.client.GuardedCaller.CallPriority;
import io.inspector.client.ProcessApiClient;
import io.inspector.client.TaskActionRequest;
import io.inspector.client.VariableWriteRequest;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.registry.EngineRegistry;
import java.util.List;
import org.springframework.http.HttpStatus;

/**
 * The one engine call per verb, split out of {@link CorrectiveActionService} (issue #839). Called
 * by the service's execute() only, after the audit row is open (R-AUD-01): no guard, no audit and
 * no retry lives here.
 */
final class ActionDispatcher {

    private final EngineRegistry registry;
    private final ProcessApiClient client;
    private final CmmnApiClient cmmnClient;

    ActionDispatcher(EngineRegistry registry, ProcessApiClient client, CmmnApiClient cmmnClient) {
        this.registry = registry;
        this.client = client;
        this.cmmnClient = cmmnClient;
    }

    void dispatch(ActionScope scope, EngineConfig engine, ActionVerb verb, String targetId, ActionRequest request) {
        // CMMN scope: the guard above narrowed the verb set to the two DLQ verbs, both on the
        // /cmmn-management path — byte-identical bodies to the process-api ones, sibling context
        // (move + delete live-proven 2026-07-08, HTTP 204 each).
        if (scope == ActionScope.CMMN) {
            switch (verb) {
                case RETRY_JOB -> cmmnClient.moveCmmnDeadLetterJob(engine, CallPriority.INTERACTIVE, request.jobId());
                case DELETE_DEADLETTER ->
                    cmmnClient.deleteCmmnDeadLetterJob(engine, CallPriority.INTERACTIVE, request.jobId());
                case ADD_PARTICIPANT ->
                    cmmnClient.addCaseIdentityLink(
                            engine,
                            CallPriority.INTERACTIVE,
                            targetId,
                            request.link().identityId().strip(),
                            linkType(request));
                case PLAN_ITEM_ACTION ->
                    cmmnClient.planItemAction(
                            engine,
                            CallPriority.INTERACTIVE,
                            required(request.plan().planItemInstanceId(), "plan.planItemInstanceId"),
                            planAction(request, "trigger", "enable", "disable"));
                case CHANGE_PLAN_ITEM ->
                    cmmnClient.changePlanItemState(
                            engine,
                            CallPriority.INTERACTIVE,
                            targetId,
                            required(request.plan().definitionId(), "plan.definitionId"),
                            planAction(request, "activate", "available", "terminate"));
                case TERMINATE_CASE -> cmmnClient.terminateCase(engine, CallPriority.INTERACTIVE, targetId);
                case DELETE_CASE -> cmmnClient.deleteCase(engine, CallPriority.INTERACTIVE, targetId);
                case MIGRATE_CASE -> {
                    var health = registry.healthOf(engine.id());
                    cmmnClient.migrateCase(
                            engine,
                            CallPriority.INTERACTIVE,
                            health == null ? null : health.version(),
                            CaseMigrationRoute.SINGLE,
                            targetId,
                            new CaseMigrationDocument(required(request.toCaseDefinitionId(), "toCaseDefinitionId")));
                }
                case EDIT_CASE_VARIABLE ->
                    cmmnClient.putCaseVariable(
                            engine,
                            CallPriority.INTERACTIVE,
                            targetId,
                            request.variable().name(),
                            request.variable().type(),
                            request.variable().value());
                case REMOVE_PARTICIPANT ->
                    cmmnClient.deleteCaseIdentityLink(
                            engine,
                            CallPriority.INTERACTIVE,
                            targetId,
                            request.link().identityId().strip(),
                            linkType(request));
                default ->
                    throw new IllegalStateException("CMMN verb not dispatchable: " + verb); // unreachable: guarded
            }
            return;
        }
        switch (verb) {
            case RETRY_JOB -> client.moveDeadLetterJob(engine, CallPriority.INTERACTIVE, request.jobId());
            case TRIGGER_TIMER -> client.moveTimerJob(engine, CallPriority.INTERACTIVE, request.jobId());
            case RESCHEDULE_TIMER ->
                client.rescheduleTimer(engine, CallPriority.INTERACTIVE, request.jobId(), request.dueDate());
            case MOVE_TO_HISTORY_JOB ->
                client.moveDeadLetterToHistoryJob(engine, CallPriority.INTERACTIVE, request.jobId());
            case DELETE_DEADLETTER -> client.deleteDeadLetterJob(engine, CallPriority.INTERACTIVE, request.jobId());
            case DELETE_JOB -> client.deleteJob(engine, CallPriority.INTERACTIVE, deleteLane(request), request.jobId());
            case SUSPEND -> client.suspendOrActivateInstance(engine, CallPriority.INTERACTIVE, targetId, "suspend");
            case ACTIVATE -> client.suspendOrActivateInstance(engine, CallPriority.INTERACTIVE, targetId, "activate");
            case TERMINATE_DELETE ->
                client.deleteProcessInstance(engine, CallPriority.INTERACTIVE, targetId, engineDeleteReason(request));
            case ADD_PARTICIPANT ->
                client.addInstanceIdentityLink(
                        engine,
                        CallPriority.INTERACTIVE,
                        targetId,
                        request.link().identityId().strip(),
                        linkType(request));
            case REMOVE_PARTICIPANT ->
                client.deleteInstanceIdentityLink(
                        engine,
                        CallPriority.INTERACTIVE,
                        targetId,
                        request.link().identityId().strip(),
                        linkType(request));
            case DELETE_HISTORY ->
                client.deleteHistoricProcessInstance(
                        engine, CallPriority.HOUSEKEEPING, targetId, engineDeleteReason(request));
            case DELETE_CASE_HISTORY -> cmmnClient.deleteHistoricCase(engine, CallPriority.HOUSEKEEPING, targetId);
            case PLAN_ITEM_ACTION, CHANGE_PLAN_ITEM, TERMINATE_CASE, DELETE_CASE, MIGRATE_CASE, EDIT_CASE_VARIABLE ->
                throw notOnProcess(verb);
            case EDIT_VARIABLE -> {
                ActionRequest.VariableEdit edit = request.variable();
                String executionId = blankToNull(edit.executionId());
                if (executionId != null) {
                    // Step-local: write ON the execution node. scope=local keeps the engine from
                    // promoting it to process scope (SPEC §4a; flowable-rest §2).
                    client.putExecutionVariable(
                            engine,
                            CallPriority.INTERACTIVE,
                            executionId,
                            edit.name(),
                            VariableWriteRequest.local(edit.name(), edit.type(), edit.value()));
                } else {
                    client.putInstanceVariable(
                            engine,
                            CallPriority.INTERACTIVE,
                            targetId,
                            edit.name(),
                            VariableWriteRequest.of(edit.name(), edit.type(), edit.value()));
                }
            }
            case COMPLETE_TASK ->
                client.completeTask(engine, CallPriority.INTERACTIVE, request.taskId(), typedVariables(request));
            case REASSIGN_TASK ->
                client.setTaskAssignee(
                        engine,
                        CallPriority.INTERACTIVE,
                        request.taskId(),
                        request.assignee().strip());
            case UNASSIGN_TASK -> client.setTaskAssignee(engine, CallPriority.INTERACTIVE, request.taskId(), null);
            case CLAIM_TASK ->
                client.taskAction(
                        engine, CallPriority.INTERACTIVE, request.taskId(), "claim", blankToNull(request.assignee()));
            case DELEGATE_TASK ->
                client.taskAction(
                        engine,
                        CallPriority.INTERACTIVE,
                        request.taskId(),
                        "delegate",
                        required(request.assignee(), "assignee").strip());
            case RESOLVE_TASK -> client.taskAction(engine, CallPriority.INTERACTIVE, request.taskId(), "resolve", null);
            case UPDATE_TASK ->
                client.putTask(engine, CallPriority.INTERACTIVE, request.taskId(), taskWriteBody(request.task()));
            case ADD_IDENTITY_LINK -> {
                ActionRequest.IdentityLink link = request.link();
                client.addIdentityLink(
                        engine,
                        CallPriority.INTERACTIVE,
                        request.taskId(),
                        link.family(),
                        link.identityId().strip(),
                        blankToNull(link.type()) == null
                                ? "candidate"
                                : link.type().strip());
            }
            case REMOVE_IDENTITY_LINK -> {
                ActionRequest.IdentityLink link = request.link();
                client.deleteIdentityLink(
                        engine,
                        CallPriority.INTERACTIVE,
                        request.taskId(),
                        link.family(),
                        link.identityId().strip(),
                        blankToNull(link.type()) == null
                                ? "candidate"
                                : link.type().strip());
            }
            case DELETE_TASK -> client.deleteTask(engine, CallPriority.INTERACTIVE, request.taskId());
            case UNSTICK_EVENT ->
                client.executionAction(
                        engine, CallPriority.INTERACTIVE, request.executionId(), eventBody(request.event()));
            case SUSPEND_DEFINITION ->
                client.suspendOrActivateDefinition(
                        engine,
                        CallPriority.INTERACTIVE,
                        targetId,
                        "suspend",
                        Boolean.TRUE.equals(request.includeProcessInstances()),
                        normalizedEffectiveAt(request.effectiveAt()));
            case ACTIVATE_DEFINITION ->
                client.suspendOrActivateDefinition(
                        engine,
                        CallPriority.INTERACTIVE,
                        targetId,
                        "activate",
                        Boolean.TRUE.equals(request.includeProcessInstances()),
                        normalizedEffectiveAt(request.effectiveAt()));
        }
    }

    private static ExecutionActionRequest eventBody(ActionRequest.EventTrigger event) {
        return switch (event.type()) {
            case ActionRequest.EventTrigger.MESSAGE -> ExecutionActionRequest.message(event.name());
            case ActionRequest.EventTrigger.SIGNAL -> ExecutionActionRequest.signal(event.name());
            case ActionRequest.EventTrigger.TRIGGER -> ExecutionActionRequest.trigger();
            default ->
                throw new GuardRefusedException(
                        HttpStatus.BAD_REQUEST,
                        "invalid-event-type",
                        "event.type must be message, signal or trigger — got '" + event.type() + "'.");
        };
    }

    private static List<TaskActionRequest.Variable> typedVariables(ActionRequest request) {
        if (request.variables() == null) {
            return List.of();
        }
        return request.variables().stream()
                .map(variable -> new TaskActionRequest.Variable(variable.name(), variable.type(), variable.value()))
                .toList();
    }
}
