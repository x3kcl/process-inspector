package io.inspector.action;

import static io.inspector.action.CorrectiveActionService.auditVariables;
import static io.inspector.action.CorrectiveActionService.blankToNull;
import static io.inspector.action.CorrectiveActionService.definitionKeyOf;
import static io.inspector.action.CorrectiveActionService.missingField;
import static io.inspector.action.CorrectiveActionService.required;

import io.inspector.client.GuardedCaller.CallPriority;
import io.inspector.client.ProcessApiClient;
import io.inspector.client.TaskField;
import io.inspector.client.TaskRecord;
import io.inspector.client.TaskUpdateRequest;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.registry.EngineRegistry;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.http.HttpStatus;

/**
 * Server-fresh restatement of the user-task verbs (complete, reassign, claim, delegate, resolve,
 * update, identity links, delete), split out of {@link CorrectiveActionService} (issue #839). Read
 * only: the one engine write stays in the service's dispatch.
 */
final class TaskActionTargets {

    private final EngineRegistry registry;
    private final ProcessApiClient client;

    TaskActionTargets(EngineRegistry registry, ProcessApiClient client) {
        this.registry = registry;
        this.client = client;
    }

    ActionTarget taskTarget(EngineConfig engine, String instanceId, String taskId, ActionRequest request) {
        TaskRecord task = client.getTask(engine, CallPriority.INTERACTIVE, taskId);
        if (task == null) {
            throw new GuardRefusedException(
                    HttpStatus.NOT_FOUND,
                    "task-gone",
                    "Task " + taskId + " is not open (already completed?). Nothing happened.");
        }
        String owner = task.processInstanceId();
        if (owner != null && !instanceId.equals(owner)) {
            throw new GuardRefusedException(
                    HttpStatus.BAD_REQUEST,
                    "task-instance-mismatch",
                    "Task " + taskId + " belongs to instance " + owner + ", not " + instanceId + ".");
        }
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("schema", "complete-task/v1");
        payload.put("taskId", taskId);
        payload.put("taskName", task.name());
        payload.put("variables", auditVariables(request.variables()));
        // #184: free — the task response already carries processDefinitionId.
        return new ActionTarget(payload, taskId, "task id", null, definitionKeyOf(task.processDefinitionId()));
    }

    /**
     * Reassign / return-to-team restatement. {@code GET /runtime/tasks/{taskId}} returns only
     * OPEN tasks, so a null here IS the active-task gate — a completed task can no longer have
     * its assignee changed (R-SAFE: reassignment only on currently active user tasks). The
     * audit payload records the old and new assignee so the delta is reconstructable.
     */
    ActionTarget taskAssignTarget(
            EngineConfig engine, ActionVerb verb, String instanceId, String taskId, ActionRequest request) {
        TaskRecord task = client.getTask(engine, CallPriority.INTERACTIVE, taskId);
        if (task == null) {
            throw new GuardRefusedException(
                    HttpStatus.NOT_FOUND,
                    "task-not-active",
                    "Task " + taskId + " is not an active user task (completed or already gone?) — an assignee can"
                            + " only be changed on a live task. Nothing happened.");
        }
        String owner = task.processInstanceId();
        if (owner != null && !instanceId.equals(owner)) {
            throw new GuardRefusedException(
                    HttpStatus.BAD_REQUEST,
                    "task-instance-mismatch",
                    "Task " + taskId + " belongs to instance " + owner + ", not " + instanceId + ".");
        }
        String oldAssignee = task.assignee();
        String newAssignee = verb == ActionVerb.REASSIGN_TASK
                ? required(request.assignee(), "assignee").strip()
                : null;
        if (verb == ActionVerb.REASSIGN_TASK) {
            requireIdentity(engine, "users", newAssignee);
        }
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("schema", verb.path() + "/v1");
        payload.put("taskId", taskId);
        payload.put("taskName", task.name());
        payload.put("oldAssignee", oldAssignee);
        payload.put("newAssignee", newAssignee);
        // #184: free — the task response already carries processDefinitionId.
        return new ActionTarget(payload, taskId, "task id", null, definitionKeyOf(task.processDefinitionId()));
    }

    /**
     * Claim, delegate, resolve, property update, identity-link edit, and delete. The live task
     * read is the active-task gate. IDM is consulted only when the probe said the engine bundles
     * it — a missing IDM route is not "user missing".
     */
    ActionTarget taskAdminTarget(
            EngineConfig engine, ActionVerb verb, String instanceId, String taskId, ActionRequest request) {
        TaskRecord task = liveTask(engine, instanceId, taskId);
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("schema", verb.path() + "/v1");
        payload.put("taskId", taskId);
        payload.put("taskName", task.name());
        switch (verb) {
            case CLAIM_TASK -> {
                String assignee = blankToNull(request.assignee());
                if (assignee != null) {
                    requireIdentity(engine, "users", assignee);
                }
                payload.put("oldAssignee", task.assignee());
                payload.put("newAssignee", assignee);
            }
            case DELEGATE_TASK -> {
                String assignee = required(request.assignee(), "assignee").strip();
                requireIdentity(engine, "users", assignee);
                payload.put("oldAssignee", task.assignee());
                payload.put("newAssignee", assignee);
            }
            case RESOLVE_TASK -> {
                String state = task.delegationState();
                if (state == null || !"pending".equalsIgnoreCase(state)) {
                    throw new GuardRefusedException(
                            HttpStatus.BAD_REQUEST,
                            "not-delegated",
                            "Task " + taskId + " is not delegated. Delegate it first. Nothing happened.");
                }
                payload.put("delegationState", state);
            }
            case UPDATE_TASK -> payload.put("changes", taskChanges(engine, task, request));
            case ADD_IDENTITY_LINK, REMOVE_IDENTITY_LINK -> payload.put("link", checkedLink(engine, verb, request));
            case DELETE_TASK -> payload.put("processInstanceId", task.processInstanceId());
            default -> throw new IllegalStateException("not a task-admin verb: " + verb);
        }
        String token = verb == ActionVerb.DELETE_TASK ? taskId : null;
        return new ActionTarget(payload, token, "task id", null, definitionKeyOf(task.processDefinitionId()));
    }

    static String linkType(ActionRequest request) {
        ActionRequest.IdentityLink link = request.link();
        if (link == null || blankToNull(link.type()) == null) {
            return "participant";
        }
        return link.type().strip();
    }

    private TaskRecord liveTask(EngineConfig engine, String instanceId, String taskId) {
        TaskRecord task = client.getTask(engine, CallPriority.INTERACTIVE, taskId);
        if (task == null) {
            throw new GuardRefusedException(
                    HttpStatus.NOT_FOUND,
                    "task-gone",
                    "Task " + taskId + " is not open (already completed?). Nothing happened.");
        }
        String owner = task.processInstanceId();
        if (owner != null && !instanceId.equals(owner)) {
            throw new GuardRefusedException(
                    HttpStatus.BAD_REQUEST,
                    "task-instance-mismatch",
                    "Task " + taskId + " belongs to instance " + owner + ", not " + instanceId + ".");
        }
        return task;
    }

    /** Skip the lookup when IDM was not probed present. Never treat "IDM absent" as "user missing". */
    void requireIdentity(EngineConfig engine, String family, String identityId) {
        var caps = registry.healthOf(engine.id()).capabilities();
        if (caps == null || !caps.idm() || identityId == null || identityId.isBlank()) {
            return;
        }
        if (!client.idmIdentityExists(engine, CallPriority.INTERACTIVE, family, identityId)) {
            String kind = "groups".equals(family) ? "Group" : "User";
            throw new GuardRefusedException(
                    HttpStatus.BAD_REQUEST,
                    "identity-missing",
                    kind + " '" + identityId + "' is not in this engine's IDM. Nothing happened.");
        }
    }

    private Map<String, Object> taskChanges(EngineConfig engine, TaskRecord task, ActionRequest request) {
        ActionRequest.TaskPatch patch = request.task();
        if (patch == null) {
            throw missingField("task");
        }
        Map<String, Object> changes = new LinkedHashMap<>();
        putChange(changes, "name", task.name(), patch.name());
        putChange(changes, "description", task.description(), patch.description());
        putChange(changes, "owner", task.owner(), patch.owner());
        putChange(changes, "dueDate", task.dueDate(), patch.dueDate());
        putChange(changes, "category", task.category(), patch.category());
        if (patch.priority() != null) {
            Map<String, Object> pair = new LinkedHashMap<>();
            pair.put("old", task.priority());
            pair.put("new", patch.priority());
            changes.put("priority", pair);
        }
        if (changes.isEmpty()) {
            throw new GuardRefusedException(
                    HttpStatus.BAD_REQUEST, "task-patch-empty", "Name a field to change. Nothing happened.");
        }
        if (patch.dueDate() != null && !patch.dueDate().isBlank()) {
            try {
                java.time.Instant.parse(patch.dueDate());
            } catch (RuntimeException e) {
                throw new GuardRefusedException(
                        HttpStatus.BAD_REQUEST, "due-date-invalid", "Due date must be an ISO-8601 instant.");
            }
        }
        if (patch.owner() != null && !patch.owner().isBlank()) {
            requireIdentity(engine, "users", patch.owner().strip());
        }
        return changes;
    }

    private static void putChange(Map<String, Object> changes, String field, String old, String incoming) {
        if (incoming == null) {
            return;
        }
        Map<String, Object> pair = new LinkedHashMap<>();
        pair.put("old", old);
        pair.put("new", incoming);
        changes.put(field, pair);
    }

    private Map<String, Object> checkedLink(EngineConfig engine, ActionVerb verb, ActionRequest request) {
        ActionRequest.IdentityLink link = request.link();
        if (link == null) {
            throw missingField("link");
        }
        String family = link.family();
        if (!"users".equals(family) && !"groups".equals(family)) {
            throw new GuardRefusedException(
                    HttpStatus.BAD_REQUEST, "link-family-invalid", "link.family must be users or groups.");
        }
        String identityId = required(link.identityId(), "link.identityId").strip();
        String type =
                blankToNull(link.type()) == null ? "candidate" : link.type().strip();
        if (!"candidate".equals(type) && !"assignee".equals(type) && !"owner".equals(type)) {
            throw new GuardRefusedException(
                    HttpStatus.BAD_REQUEST, "link-type-invalid", "link.type must be candidate, assignee or owner.");
        }
        if (verb == ActionVerb.ADD_IDENTITY_LINK) {
            requireIdentity(engine, family, identityId);
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("family", family);
        body.put("identityId", identityId);
        body.put("type", type);
        return body;
    }

    static TaskUpdateRequest taskWriteBody(ActionRequest.TaskPatch patch) {
        return new TaskUpdateRequest(
                null,
                taskField(patch.name()),
                taskField(patch.description()),
                taskField(patch.owner()),
                taskField(patch.dueDate()),
                taskField(patch.category()),
                patch.priority());
    }

    /** Null leaves the field unchanged (key absent); blank clears it (key sent as null). */
    private static TaskField taskField(String value) {
        return value == null ? null : new TaskField(blankToNull(value));
    }
}
