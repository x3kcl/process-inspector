package io.inspector.action;

import static io.inspector.action.CorrectiveActionService.blankToNull;
import static io.inspector.action.CorrectiveActionService.definitionKeyOf;
import static io.inspector.action.CorrectiveActionService.missingField;
import static io.inspector.action.CorrectiveActionService.required;
import static io.inspector.action.CorrectiveActionService.requiredEdit;
import static io.inspector.action.TaskActionTargets.linkType;

import io.inspector.audit.AuditService;
import io.inspector.audit.SecretNames;
import io.inspector.client.CaseInstanceRecord;
import io.inspector.client.CmmnApiClient;
import io.inspector.client.CmmnJobRecord;
import io.inspector.client.GuardedCaller.CallPriority;
import io.inspector.client.ProcessApiClient;
import io.inspector.client.ProcessInstanceRecord;
import io.inspector.client.VariableRecord;
import io.inspector.cmmn.CaseMigrationPrecheck;
import io.inspector.cmmn.CasePlanDefinitionIds;
import io.inspector.config.InspectorProperties.EngineConfig;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpStatus;

/**
 * Server-fresh restatement of the case (CMMN) verbs, the two history deletes and the participant
 * verbs (which serve a process instance and a case alike), split out of
 * {@link CorrectiveActionService} (issue #839). Read only: the one engine write stays in the
 * service's dispatch.
 */
final class CaseActionTargets {

    private final ProcessApiClient client;
    private final CmmnApiClient cmmnClient;
    private final CaseMigrationPrecheck casePrecheck;
    private final TaskActionTargets tasks;

    CaseActionTargets(ProcessApiClient client, CmmnApiClient cmmnClient, TaskActionTargets tasks) {
        this.client = client;
        this.cmmnClient = cmmnClient;
        this.casePrecheck = new CaseMigrationPrecheck(cmmnClient);
        this.tasks = tasks;
    }

    /**
     * CMMN sibling of {@code jobTarget}: the server-fresh restatement of a CMMN dead-letter job,
     * read by-id from the {@code /cmmn-management} DLQ (cap-free hydration, spike 2026-07-08). A
     * null is the honest "already gone" refusal; ownership is checked on {@code caseInstanceId}
     * (the CMMN projection's owner key, where BPMN uses {@code processInstanceId}). The audit
     * payload records {@code scope:cmmn} and the case context so the delta is reconstructable.
     */
    ActionTarget cmmnJobTarget(EngineConfig engine, String caseInstanceId, String jobId, ActionVerb verb) {
        CmmnJobRecord job = cmmnClient.getCmmnDeadLetterJob(engine, CallPriority.INTERACTIVE, jobId);
        if (job == null) {
            throw new GuardRefusedException(
                    HttpStatus.NOT_FOUND,
                    "job-gone",
                    "CMMN dead-letter job " + jobId + " is no longer in the dead-letter lane"
                            + " (already retried, fired or deleted?). Nothing happened.");
        }
        String owner = job.caseInstanceId();
        if (owner != null && !caseInstanceId.equals(owner)) {
            throw new GuardRefusedException(
                    HttpStatus.BAD_REQUEST,
                    "job-case-mismatch",
                    "Job " + jobId + " belongs to case " + owner + ", not " + caseInstanceId + ".");
        }
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("schema", verb.path() + "/v1");
        payload.put("scope", "cmmn");
        payload.put("jobId", jobId);
        payload.put("caseInstanceId", caseInstanceId);
        payload.put("caseDefinitionId", job.caseDefinitionId());
        payload.put("planItemInstanceId", job.planItemInstanceId());
        payload.put("elementId", job.elementId());
        payload.put("exceptionMessage", job.exceptionMessage());
        return new ActionTarget(payload, jobId, "job id", null);
    }

    ActionTarget historyTarget(EngineConfig engine, String id, boolean cmmn) {
        CaseInstanceRecord caseRow =
                cmmn ? cmmnClient.getHistoricCmmnCaseInstance(engine, CallPriority.HOUSEKEEPING, id) : null;
        ProcessInstanceRecord instance =
                cmmn ? null : client.getHistoricProcessInstance(engine, CallPriority.HOUSEKEEPING, id);
        if (caseRow == null && instance == null) {
            throw new GuardRefusedException(
                    HttpStatus.NOT_FOUND,
                    "history-gone",
                    (cmmn ? "Case " : "Instance ") + id + " has no historic row. Nothing happened.");
        }
        if ((cmmn ? caseRow.endTime() : instance.endTime()) == null) {
            throw new GuardRefusedException(
                    HttpStatus.CONFLICT,
                    "still-running",
                    (cmmn ? "Case " : "Instance ") + id + " is still running. Nothing happened.");
        }
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("schema", cmmn ? "delete-case-history/v1" : "delete-history/v1");
        payload.put("id", id);
        Object definitionId = cmmn ? caseRow.caseDefinitionId() : instance.processDefinitionId();
        return new ActionTarget(payload, id, "instance id", null, definitionKeyOf(definitionId));
    }

    static GuardRefusedException notOnProcess(ActionVerb verb) {
        return new GuardRefusedException(
                HttpStatus.BAD_REQUEST,
                "verb-not-bpmn",
                "'" + verb.path() + "' is a CMMN case verb. Nothing happened.");
    }

    ActionTarget caseOpsTarget(EngineConfig engine, ActionVerb verb, String caseId, ActionRequest request) {
        CaseInstanceRecord row = cmmnClient.getCmmnCaseInstance(engine, CallPriority.INTERACTIVE, caseId);
        if (row == null) {
            throw new GuardRefusedException(
                    HttpStatus.NOT_FOUND, "case-not-running", "Case " + caseId + " is not running. Nothing happened.");
        }
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("schema", verb.path() + "/v1");
        payload.put("caseId", caseId);
        Object current = null;
        if (verb == ActionVerb.PLAN_ITEM_ACTION || verb == ActionVerb.CHANGE_PLAN_ITEM) {
            if (request.plan() == null) {
                throw missingField("plan");
            }
            payload.put("action", request.plan().action());
            payload.put("planItemInstanceId", request.plan().planItemInstanceId());
            payload.put("definitionId", request.plan().definitionId());
        }
        if (verb == ActionVerb.MIGRATE_CASE) {
            String toId = required(request.toCaseDefinitionId(), "toCaseDefinitionId");
            String fromId = row.caseDefinitionId();
            if (toId.equals(fromId)) {
                throw new GuardRefusedException(
                        HttpStatus.CONFLICT,
                        "same-definition-target",
                        "Case " + caseId + " already runs definition " + fromId + ". Nothing happened.");
            }
            List<String> active = casePrecheck.activePlanItemDefinitionIds(engine, caseId);
            Set<String> model = casePrecheck.planDefinitionIds(engine, toId);
            List<String> absent = CasePlanDefinitionIds.missing(active, model);
            if (!absent.isEmpty()) {
                throw new GuardRefusedException(
                        HttpStatus.UNPROCESSABLE_ENTITY,
                        "plan-item-not-in-target",
                        "Cannot migrate case " + caseId + ": active plan-item definition id(s) " + absent
                                + " are not in the target case model. Nothing happened.");
            }
            payload.put("fromCaseDefinitionId", fromId);
            payload.put("toCaseDefinitionId", toId);
            payload.put("activePlanItemDefinitionIds", active);
            return new ActionTarget(payload, caseId, "case id", null);
        }
        if (verb == ActionVerb.EDIT_CASE_VARIABLE) {
            ActionRequest.VariableEdit edit = requiredEdit(request);
            VariableRecord variable = cmmnClient.getCaseVariable(engine, CallPriority.INTERACTIVE, caseId, edit.name());
            if (variable == null) {
                throw new GuardRefusedException(
                        HttpStatus.NOT_FOUND,
                        "variable-not-found",
                        "Case variable '" + edit.name() + "' does not exist. Nothing happened.");
            }
            current = variable.value();
            boolean secret = SecretNames.isSecret(edit.name());
            payload.put("name", edit.name());
            payload.put("oldValue", secret ? AuditService.REDACTED : current);
            payload.put("newValue", secret ? AuditService.REDACTED : edit.value());
        }
        String businessKey = row.businessKey() == null ? caseId : row.businessKey();
        return new ActionTarget(payload, businessKey, "business key", current);
    }

    static String planAction(ActionRequest request, String... allowed) {
        String action =
                request.plan() == null ? null : blankToNull(request.plan().action());
        if (action == null) {
            throw missingField("plan.action");
        }
        for (String candidate : allowed) {
            if (candidate.equals(action)) {
                return action;
            }
        }
        throw new GuardRefusedException(
                HttpStatus.BAD_REQUEST,
                "plan-action-invalid",
                "plan.action must be one of " + String.join(", ", allowed) + ".");
    }

    ActionTarget participantTarget(
            EngineConfig engine, String instanceId, ActionRequest request, ActionVerb verb, boolean cmmn) {
        ActionRequest.IdentityLink link = request.link();
        if (link == null) {
            throw missingField("link");
        }
        if (link.family() != null && !"users".equals(link.family())) {
            throw new GuardRefusedException(
                    HttpStatus.BAD_REQUEST,
                    "link-family-invalid",
                    "Participants are users. This API has no group link. Nothing happened.");
        }
        String user = required(link.identityId(), "link.identityId").strip();
        String type = linkType(request);
        if (verb == ActionVerb.REMOVE_PARTICIPANT && "starter".equals(type)) {
            throw new GuardRefusedException(
                    HttpStatus.BAD_REQUEST,
                    "starter-link",
                    "The starter link is history, not a permission. Nothing happened.");
        }
        if (verb == ActionVerb.ADD_PARTICIPANT) {
            tasks.requireIdentity(engine, "users", user);
        }
        if (cmmn) {
            if (cmmnClient.getCmmnCaseInstance(engine, CallPriority.INTERACTIVE, instanceId) == null) {
                throw new GuardRefusedException(
                        HttpStatus.NOT_FOUND,
                        "case-not-running",
                        "Case " + instanceId + " is not running. Nothing happened.");
            }
        } else if (client.getRuntimeProcessInstance(engine, CallPriority.INTERACTIVE, instanceId) == null) {
            throw new GuardRefusedException(
                    HttpStatus.NOT_FOUND,
                    "instance-not-running",
                    "Instance " + instanceId + " is not running. Nothing happened.");
        }
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("schema", verb.path() + "/v1");
        payload.put("user", user);
        payload.put("type", type);
        payload.put("scope", cmmn ? "cmmn" : "bpmn");
        return new ActionTarget(payload, null, null, null);
    }
}
