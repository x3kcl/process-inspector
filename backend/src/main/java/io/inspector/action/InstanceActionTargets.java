package io.inspector.action;

import static io.inspector.action.CorrectiveActionService.blankToNull;
import static io.inspector.action.CorrectiveActionService.definitionKeyOf;
import static io.inspector.action.CorrectiveActionService.missingField;
import static io.inspector.action.CorrectiveActionService.required;

import io.inspector.audit.AuditService;
import io.inspector.audit.SecretNames;
import io.inspector.client.ExecutionRecord;
import io.inspector.client.GuardedCaller.CallPriority;
import io.inspector.client.JobRecord;
import io.inspector.client.ProcessApiClient;
import io.inspector.client.ProcessApiClient.JobLaneKind;
import io.inspector.client.ProcessDefinitionRecord;
import io.inspector.client.ProcessInstanceRecord;
import io.inspector.client.VariableRecord;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.registry.EngineRegistry;
import java.time.DateTimeException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;
import org.springframework.http.HttpStatus;

/**
 * Server-fresh restatement of the job, instance, variable, event and definition verbs, with the
 * timer-reschedule guard, the delete-job lane and the variable compare they need, split out of
 * {@link CorrectiveActionService} (issue #839). Read only: the one engine write stays in the
 * service's dispatch.
 */
final class InstanceActionTargets {

    private final EngineRegistry registry;
    private final ProcessApiClient client;

    InstanceActionTargets(EngineRegistry registry, ProcessApiClient client) {
        this.registry = registry;
        this.client = client;
    }

    void requireTimerReschedule(EngineConfig engine, ActionRequest request) {
        var caps = registry.healthOf(engine.id()).capabilities();
        if (caps == null || !caps.timerReschedule()) {
            String version = registry.healthOf(engine.id()).version();
            throw new GuardRefusedException(
                    HttpStatus.BAD_REQUEST,
                    "timer-reschedule-unsupported",
                    "needs Flowable 7.x (engine is " + (version == null ? "unknown" : version)
                            + "). Nothing happened.");
        }
        String due = request.dueDate();
        if (due == null || due.isBlank()) {
            throw new GuardRefusedException(
                    HttpStatus.BAD_REQUEST, "due-date-required", "A future due date is required.");
        }
        try {
            if (!java.time.Instant.parse(due).isAfter(java.time.Instant.now())) {
                throw new GuardRefusedException(
                        HttpStatus.BAD_REQUEST,
                        "due-date-past",
                        "The due date must be in the future. Nothing happened.");
            }
        } catch (java.time.DateTimeException e) {
            throw new GuardRefusedException(
                    HttpStatus.BAD_REQUEST, "due-date-invalid", "dueDate must be an ISO-8601 instant.");
        }
    }

    static JobLaneKind deleteLane(ActionRequest request) {
        String lane = request.jobLane();
        if (lane == null) {
            throw new GuardRefusedException(HttpStatus.BAD_REQUEST, "job-lane-required", "jobLane is required.");
        }
        return switch (lane.toLowerCase(java.util.Locale.ROOT)) {
            case "executable", "jobs" -> JobLaneKind.EXECUTABLE;
            case "timer" -> JobLaneKind.TIMER;
            case "suspended" -> JobLaneKind.SUSPENDED;
            case "history" -> JobLaneKind.HISTORY;
            default ->
                throw new GuardRefusedException(
                        HttpStatus.BAD_REQUEST,
                        "job-lane-unsupported",
                        "delete-job does not cover lane '" + lane + "'. Dead-letter delete stays delete-deadletter.");
        };
    }

    ActionTarget jobTarget(EngineConfig engine, JobLaneKind lane, String instanceId, String jobId, ActionVerb verb) {
        JobRecord job = client.getJob(engine, CallPriority.INTERACTIVE, lane, jobId);
        if (job == null) {
            throw new GuardRefusedException(
                    HttpStatus.NOT_FOUND,
                    "job-gone",
                    "Job " + jobId + " is no longer in the " + lane.name().toLowerCase() + " lane"
                            + " (already retried, fired or deleted?). Nothing happened.");
        }
        String owner = job.processInstanceId();
        if (owner != null && !instanceId.equals(owner)) {
            throw new GuardRefusedException(
                    HttpStatus.BAD_REQUEST,
                    "job-instance-mismatch",
                    "Job " + jobId + " belongs to instance " + owner + ", not " + instanceId + ".");
        }
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("schema", verb.path() + "/v1");
        payload.put("jobId", jobId);
        payload.put("elementId", job.elementId());
        payload.put("exceptionMessage", job.exceptionMessage());
        payload.put("dueDate", job.dueDate());
        if (verb == ActionVerb.RESCHEDULE_TIMER && job.exceptionMessage() != null) {
            throw new GuardRefusedException(
                    HttpStatus.BAD_REQUEST,
                    "retry-timer",
                    "Job " + jobId
                            + " is a failing job waiting to retry. Reschedule would change that retry. Nothing happened.");
        }
        // #184: free — the job response already carries processDefinitionId.
        return new ActionTarget(payload, jobId, "job id", null, definitionKeyOf(job.processDefinitionId()));
    }

    ActionTarget instanceTarget(EngineConfig engine, String instanceId) {
        ProcessInstanceRecord instance = client.getRuntimeProcessInstance(engine, CallPriority.INTERACTIVE, instanceId);
        if (instance == null) {
            throw new GuardRefusedException(
                    HttpStatus.NOT_FOUND,
                    "instance-not-running",
                    "Instance " + instanceId + " is not running on '" + engine.id()
                            + "' (completed or already deleted?). Nothing happened.");
        }
        String businessKey = instance.businessKey();
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("businessKey", businessKey);
        payload.put("processDefinitionId", instance.processDefinitionId());
        payload.put("suspended", instance.suspended());
        // Typed token = the business key; instances without one fall back to the instance id.
        String token = businessKey != null ? businessKey : instanceId;
        // #184: free — already read into the payload above.
        return new ActionTarget(payload, token, "business key", null, definitionKeyOf(instance.processDefinitionId()));
    }

    /**
     * Server-fresh restatement of an edit-variable target, scope-aware. A blank
     * {@code executionId} is the process (case) scope — the pre-step-local path, read via
     * {@code /runtime/process-instances}. A non-blank one is the execution-local
     * ("step-local") scope (SPEC §4a): the execution is first re-read and ownership-checked
     * against the instance (a foreign execution id is refused, not blindly written), then the
     * variable is read {@code scope=local} so the CAS pre-check sees the exact row the write
     * will touch — never a process-scope value shadowed down the tree.
     */
    ActionTarget variableTarget(EngineConfig engine, String instanceId, ActionRequest request) {
        ActionRequest.VariableEdit edit = requiredEdit(request);
        String executionId = blankToNull(edit.executionId());
        boolean local = executionId != null;

        String activityId = null;
        VariableRecord row;
        if (local) {
            ExecutionRecord execution = client.getExecution(engine, CallPriority.INTERACTIVE, executionId);
            if (execution == null) {
                throw new GuardRefusedException(
                        HttpStatus.NOT_FOUND,
                        "execution-gone",
                        "Execution " + executionId + " no longer exists (instance moved on?). Nothing happened.");
            }
            String owner = execution.processInstanceId();
            if (owner != null && !instanceId.equals(owner)) {
                throw new GuardRefusedException(
                        HttpStatus.BAD_REQUEST,
                        "execution-instance-mismatch",
                        "Execution " + executionId + " belongs to instance " + owner + ", not " + instanceId + ".");
            }
            activityId = execution.activityId();
            row = client.getExecutionVariable(engine, CallPriority.INTERACTIVE, executionId, edit.name());
            if (row == null) {
                throw new GuardRefusedException(
                        HttpStatus.NOT_FOUND,
                        "variable-not-found",
                        "Step-local variable '" + edit.name() + "' does not exist on execution " + executionId
                                + " — edit-variable changes existing values only. Nothing happened.");
            }
        } else {
            row = client.getInstanceVariable(engine, CallPriority.INTERACTIVE, instanceId, edit.name());
            if (row == null) {
                throw new GuardRefusedException(
                        HttpStatus.NOT_FOUND,
                        "variable-not-found",
                        "Variable '" + edit.name() + "' does not exist on running instance " + instanceId
                                + " — edit-variable changes existing values only. Nothing happened.");
            }
        }

        Object current = row.value();
        boolean secret = AuditService.isSecretName(edit.name());
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("schema", "edit-variable/v1");
        payload.put("name", edit.name());
        payload.put("scope", local ? "local" : "process");
        if (local) {
            payload.put("executionId", executionId);
            payload.put("activityId", activityId);
        }
        payload.put("valueType", edit.type() != null ? edit.type() : row.type());
        payload.put("oldValue", secret ? AuditService.REDACTED : current);
        payload.put("expectedOldValue", secret ? AuditService.REDACTED : edit.expectedOldValue());
        payload.put("newValue", secret ? AuditService.REDACTED : edit.value());
        return new ActionTarget(payload, null, null, current);
    }

    ActionTarget executionTarget(EngineConfig engine, String instanceId, ActionRequest request) {
        String executionId = required(request.executionId(), "executionId");
        ActionRequest.EventTrigger event = request.event();
        if (event == null || blankToNull(event.type()) == null) {
            throw missingField("event.type (message | signal | trigger)");
        }
        boolean needsName = ActionRequest.EventTrigger.MESSAGE.equals(event.type())
                || ActionRequest.EventTrigger.SIGNAL.equals(event.type());
        if (needsName && blankToNull(event.name()) == null) {
            throw missingField("event.name");
        }
        ExecutionRecord execution = client.getExecution(engine, CallPriority.INTERACTIVE, executionId);
        if (execution == null) {
            throw new GuardRefusedException(
                    HttpStatus.NOT_FOUND,
                    "execution-gone",
                    "Execution " + executionId + " no longer exists (instance moved on?). Nothing happened.");
        }
        String owner = execution.processInstanceId();
        if (owner != null && !instanceId.equals(owner)) {
            throw new GuardRefusedException(
                    HttpStatus.BAD_REQUEST,
                    "execution-instance-mismatch",
                    "Execution " + executionId + " belongs to instance " + owner + ", not " + instanceId + ".");
        }
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("schema", "unstick-event/v1");
        payload.put("executionId", executionId);
        payload.put("eventType", event.type());
        payload.put("eventName", event.name());
        payload.put("activityId", execution.activityId());
        return new ActionTarget(payload, null, null, null);
    }

    ActionTarget definitionTarget(EngineConfig engine, String definitionId, ActionRequest request) {
        ProcessDefinitionRecord definition =
                client.getProcessDefinition(engine, CallPriority.INTERACTIVE, definitionId);
        if (definition == null) {
            throw new GuardRefusedException(
                    HttpStatus.NOT_FOUND,
                    "definition-not-found",
                    "Process definition " + definitionId + " does not exist on '" + engine.id() + "'.");
        }
        String key = String.valueOf(definition.key());
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("schema", "suspend-definition/v1");
        payload.put("definitionId", definitionId);
        payload.put("definitionKey", key);
        payload.put("version", definition.version());
        payload.put("includeProcessInstances", Boolean.TRUE.equals(request.includeProcessInstances()));
        String effectiveAt = normalizedEffectiveAt(request.effectiveAt());
        if (effectiveAt != null) {
            payload.put("effectiveAt", effectiveAt);
        }
        return new ActionTarget(payload, key, "definition key", null, key);
    }

    /**
     * The instance's timer job on the same activity after a reschedule, or null when it is not
     * exactly one other job (or the read fails — the verb already succeeded, never fail it here).
     */
    String replacementTimerJob(EngineConfig engine, String instanceId, ActionTarget target) {
        try {
            Object oldId = target.auditPayload().get("jobId");
            Object element = target.auditPayload().get("elementId");
            var page = client.listJobs(
                    engine,
                    CallPriority.INTERACTIVE,
                    JobLaneKind.TIMER,
                    Map.of("processInstanceId", instanceId),
                    0,
                    50);
            var same = page.dataOrEmpty().stream()
                    .filter(j -> !j.id().equals(oldId) && java.util.Objects.equals(j.elementId(), element))
                    .toList();
            return same.size() == 1 ? same.get(0).id() : null;
        } catch (RuntimeException e) {
            return null;
        }
    }

    static boolean sameValue(Object expected, Object actual) {
        if (expected instanceof Number e && actual instanceof Number a) {
            if (isIntegral(e) && isIntegral(a)) {
                return e.longValue() == a.longValue();
            }
            return Double.compare(e.doubleValue(), a.doubleValue()) == 0;
        }
        return Objects.equals(expected, actual);
    }

    private static boolean isIntegral(Number n) {
        return n instanceof Integer || n instanceof Long || n instanceof Short || n instanceof Byte;
    }

    static ActionRequest.VariableEdit requiredEdit(ActionRequest request) {
        ActionRequest.VariableEdit edit = request.variable();
        if (edit == null || blankToNull(edit.name()) == null) {
            throw missingField("variable.name");
        }
        // #742 (R-AUD-11): a secret-named variable is read masked, so its CAS runs on the opaque
        // token of that read. An expectedOldValue would turn the CAS into a value oracle (a right
        // guess applies, a wrong one 409s), so it is refused rather than compared.
        if (SecretNames.isSecret(edit.name())
                && (edit.expectedOldValue() != null || blankToNull(edit.expectedValueToken()) == null)) {
            throw new GuardRefusedException(
                    HttpStatus.BAD_REQUEST,
                    "secret-variable-needs-token",
                    "'" + edit.name() + "' is secret-named: send the expectedValueToken from its masked read,"
                            + " not an expectedOldValue. Nothing happened.");
        }
        return edit;
    }

    /** ISO-8601 instant. Blank is "now". Anything else is a 400 — the engine must not guess. */
    static String normalizedEffectiveAt(String raw) {
        String value = blankToNull(raw);
        if (value == null) {
            return null;
        }
        try {
            return Instant.parse(value).toString();
        } catch (DateTimeException ignored) {
            try {
                return OffsetDateTime.parse(value).toInstant().toString();
            } catch (DateTimeException e) {
                throw new GuardRefusedException(
                        HttpStatus.BAD_REQUEST,
                        "invalid-effective-at",
                        "effectiveAt must be an ISO-8601 instant, for example 2026-10-22T06:00:00Z.");
            }
        }
    }
}
