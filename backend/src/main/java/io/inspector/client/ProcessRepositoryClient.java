package io.inspector.client;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import io.inspector.client.GuardedCaller.CallPriority;
import io.inspector.config.InspectorProperties.EngineConfig;
import java.util.List;
import java.util.Map;
import org.springframework.http.MediaType;
import org.springframework.web.client.HttpClientErrorException;

/** Process-definition, deployment, and flow-surgery calls. Moved from ProcessApiClient (issue #475). */
final class ProcessRepositoryClient {

    private final GuardedCaller guarded;

    ProcessRepositoryClient(GuardedCaller guarded) {
        this.guarded = guarded;
    }

    /** GET /repository/process-definitions/{definitionId} — server-fresh definition restatement. */
    public ProcessDefinitionRecord getProcessDefinition(
            EngineConfig engine, CallPriority priority, String definitionId) {
        try {
            return guarded.call(
                    engine,
                    priority,
                    () -> guarded.readClient(engine)
                            .get()
                            .uri("/repository/process-definitions/{id}", definitionId)
                            .retrieve()
                            .body(ProcessDefinitionRecord.class));
        } catch (HttpClientErrorException.NotFound e) {
            return null;
        }
    }

    /**
     * PUT /repository/process-definitions/{definitionId} {"action":"suspend"|"activate",
     * "includeProcessInstances":…} — the "bad deploy" brake (SPEC §5 tier 3).
     */
    public void suspendOrActivateDefinition(
            EngineConfig engine,
            CallPriority priority,
            String definitionId,
            String action,
            boolean includeProcessInstances) {
        suspendOrActivateDefinition(engine, priority, definitionId, action, includeProcessInstances, null);
    }

    /**
     * Same PUT, with an optional ISO-8601 {@code date} so the engine schedules the suspend or
     * activate instead of applying it on this call (#483 S6). Null date omits the field.
     */
    public void suspendOrActivateDefinition(
            EngineConfig engine,
            CallPriority priority,
            String definitionId,
            String action,
            boolean includeProcessInstances,
            String effectiveAt) {
        ProcessDefinitionActionRequest body =
                new ProcessDefinitionActionRequest(action, includeProcessInstances, effectiveAt);
        guarded.run(
                engine,
                priority,
                action,
                () -> guarded.writeClient(engine)
                        .put()
                        .uri("/repository/process-definitions/{id}", definitionId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .body(body)
                        .retrieve()
                        .toBodilessEntity());
    }

    /* ---------- v1.1 flow-surgery calls (SPEC §5 tier 2, flowable-rest skill §4) ---------- */

    /**
     * GET /repository/process-definitions/{id}/model — the engine's parsed BpmnModel as
     * JSON. Element entries carry {@code loopCharacteristics} explicitly, which is the
     * authoritative multi-instance signal for the change-state guardrails. (Gateway TYPES
     * are NOT distinguishable in this serialization — parallel-gateway analysis reads the
     * deployed XML instead, see {@link #processDefinitionResourceData}.) Null = unknown id.
     */
    @SuppressWarnings("unchecked")
    public Map<String, Object> getProcessDefinitionModel(
            EngineConfig engine, CallPriority priority, String definitionId) {
        try {
            return guarded.call(
                    engine,
                    priority,
                    () -> guarded.readClient(engine)
                            .get()
                            .uri("/repository/process-definitions/{id}/model", definitionId)
                            .retrieve()
                            .body(Map.class));
        } catch (HttpClientErrorException.NotFound e) {
            return null;
        }
    }

    /**
     * GET /repository/process-definitions/{id}/resourcedata — the deployed BPMN XML by
     * DEFINITION id (no deployment/resource-name indirection). Used for the structural
     * analysis the /model JSON cannot express (gateway element types). Null = unknown id.
     */
    public String processDefinitionResourceData(EngineConfig engine, CallPriority priority, String definitionId) {
        try {
            return GuardedCaller.utf8(guarded.call(
                    engine,
                    priority,
                    () -> guarded.readClient(engine)
                            .get()
                            .uri("/repository/process-definitions/{id}/resourcedata", definitionId)
                            .retrieve()
                            .body(byte[].class)));
        } catch (HttpClientErrorException.NotFound e) {
            return null;
        }
    }

    /**
     * POST /runtime/process-instances/{id}/change-state — the token move. The body is
     * EXACTLY the payload the preview showed the operator ({@code cancelActivityIds} /
     * {@code startActivityIds}); the service audits it verbatim before dispatch.
     */
    public void changeActivityState(
            EngineConfig engine, CallPriority priority, String processInstanceId, ChangeActivityStateRequest body) {
        guarded.run(
                engine,
                priority,
                "change-state",
                () -> guarded.writeClient(engine)
                        .post()
                        .uri("/runtime/process-instances/{id}/change-state", processInstanceId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .body(body)
                        .retrieve()
                        .toBodilessEntity());
    }

    /**
     * POST /runtime/process-instances/{id}/migrate — instance migration to another deployed
     * version of the same process key (the only migration route up to 7.2; 8.0 adds
     * {@link #validateMigration}). The body is the migration document
     * ({@code toProcessDefinitionId} + {@code activityMappings}), returns empty on success; the
     * engine rejects the WHOLE document atomically (HTTP 500 with a verbatim message) when a
     * required activity mapping is missing. The service audits the document verbatim before
     * dispatch and never retries.
     */
    public void migrateInstance(
            EngineConfig engine, CallPriority priority, String processInstanceId, MigrationDocument migrationDocument) {
        guarded.run(
                engine,
                priority,
                "migrate",
                () -> guarded.writeClient(engine)
                        .post()
                        .uri("/runtime/process-instances/{id}/migrate", processInstanceId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .body(migrationDocument)
                        .retrieve()
                        .toBodilessEntity());
    }

    /**
     * POST /runtime/process-instances/{id}/validate-migration — the engine's own check of a
     * migration document, <b>Flowable 8.0+ only</b> (measured 2026-12-25, INSTANCE-MIGRATION.md
     * §2.1). A READ despite the verb: side-effect-free on the engine, so it runs on the read client
     * (read timeout), is not audited and carries no corrective verb. The engine answers 200 with
     * {@code {"validationMessages":[…]}} for valid AND rejected documents — an empty list is the
     * "valid" answer, there is no flag. Returns that list verbatim.
     *
     * <p>Callers MUST gate on the {@code migrationValidation} capability: on 7.x the route is
     * absent and the engine answers 500 "No endpoint", which counts against the circuit breaker.
     * Never retried here; a failure propagates.
     */
    public List<String> validateMigration(
            EngineConfig engine, CallPriority priority, String processInstanceId, MigrationDocument migrationDocument) {
        ValidationResult result = guarded.call(
                engine,
                priority,
                () -> guarded.readClient(engine)
                        .post()
                        .uri("/runtime/process-instances/{id}/validate-migration", processInstanceId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .body(migrationDocument)
                        .retrieve()
                        .body(ValidationResult.class));
        if (result == null || result.validationMessages() == null) {
            // A 200 without the one documented key is not a clean bill: let the caller note a failure.
            throw new IllegalStateException("validate-migration answered without validationMessages");
        }
        return List.copyOf(result.validationMessages());
    }

    /** The whole validate-migration response body on 8.0.0: one key. */
    @JsonIgnoreProperties(ignoreUnknown = true)
    record ValidationResult(List<String> validationMessages) {}

    /**
     * POST /runtime/process-instances — start an instance (restart-as-new). The body pins
     * either {@code processDefinitionId} (version pinned) or {@code processDefinitionKey}
     * (latest) — never both. Returns the engine's instance representation (the new id).
     */
    public ProcessInstanceRecord startProcessInstance(
            EngineConfig engine, CallPriority priority, StartProcessInstanceRequest body) {
        return guarded.call(
                engine,
                priority,
                "start-instance",
                () -> guarded.writeClient(engine)
                        .post()
                        .uri("/runtime/process-instances")
                        .contentType(MediaType.APPLICATION_JSON)
                        .body(body)
                        .retrieve()
                        .body(ProcessInstanceRecord.class));
    }

    /**
     * GET /repository/process-definitions — the catalog list. Blank filters are omitted so the
     * engine does not treat an empty string as a match. {@code latest} null means every version.
     */
    public ProcessDefinitionPage listProcessDefinitions(
            EngineConfig engine,
            CallPriority priority,
            String key,
            String nameLike,
            Boolean latest,
            String deploymentId,
            int start,
            int size) {
        return guarded.call(
                engine,
                priority,
                () -> guarded.readClient(engine)
                        .get()
                        .uri(uri -> {
                            var b = uri.path("/repository/process-definitions").queryParam("size", size);
                            if (start > 0) {
                                b.queryParam("start", start);
                            }
                            if (key != null && !key.isBlank()) {
                                b.queryParam("key", key);
                            }
                            if (nameLike != null && !nameLike.isBlank()) {
                                b.queryParam("nameLike", nameLike);
                            }
                            if (latest != null) {
                                b.queryParam("latest", latest);
                            }
                            if (deploymentId != null && !deploymentId.isBlank()) {
                                b.queryParam("deploymentId", deploymentId);
                            }
                            return b.build();
                        })
                        .retrieve()
                        .body(ProcessDefinitionPage.class));
    }

    /** GET /runtime/event-subscriptions?processDefinitionId= — start and instance subscriptions. */
    public EventSubscriptionPage listDefinitionEventSubscriptions(
            EngineConfig engine, CallPriority priority, String processDefinitionId, int size) {
        return guarded.call(
                engine,
                priority,
                () -> guarded.readClient(engine)
                        .get()
                        .uri(uri -> uri.path("/runtime/event-subscriptions")
                                .queryParam("processDefinitionId", processDefinitionId)
                                .queryParam("size", size)
                                .build())
                        .retrieve()
                        .body(EventSubscriptionPage.class));
    }

    /** GET /repository/deployments — name filter and newest-first. */
    public DeploymentPage listDeployments(
            EngineConfig engine, CallPriority priority, String nameLike, int start, int size) {
        return guarded.call(
                engine,
                priority,
                () -> guarded.readClient(engine)
                        .get()
                        .uri(uri -> {
                            var b = uri.path("/repository/deployments")
                                    .queryParam("sort", "deployTime")
                                    .queryParam("order", "desc")
                                    .queryParam("size", size);
                            if (start > 0) {
                                b.queryParam("start", start);
                            }
                            if (nameLike != null && !nameLike.isBlank()) {
                                b.queryParam("nameLike", nameLike);
                            }
                            return b.build();
                        })
                        .retrieve()
                        .body(DeploymentPage.class));
    }

    /** GET /repository/deployments/{id}. Null when the engine answers 404. */
    public DeploymentRecord getDeployment(EngineConfig engine, CallPriority priority, String deploymentId) {
        try {
            return guarded.call(
                    engine,
                    priority,
                    () -> guarded.readClient(engine)
                            .get()
                            .uri("/repository/deployments/{id}", deploymentId)
                            .retrieve()
                            .body(DeploymentRecord.class));
        } catch (HttpClientErrorException.NotFound e) {
            return null;
        }
    }

    /**
     * GET /repository/deployments/{id}/resources. The engine answers a bare JSON ARRAY here, not
     * the {data,total} page envelope (recorded on 6.8 and 7.1, #464). Never null.
     */
    public List<DeploymentResourceRecord> listDeploymentResources(
            EngineConfig engine, CallPriority priority, String deploymentId) {
        DeploymentResourceRecord[] rows = guarded.call(
                engine,
                priority,
                () -> guarded.readClient(engine)
                        .get()
                        .uri("/repository/deployments/{id}/resources", deploymentId)
                        .retrieve()
                        .body(DeploymentResourceRecord[].class));
        return rows != null ? List.of(rows) : List.of();
    }

    /**
     * DELETE /repository/deployments/{id}?cascade= — irreversible. Not retried. {@code cascade}
     * also deletes runtime instances (and, on the engine, their history).
     */
    public void deleteDeployment(EngineConfig engine, CallPriority priority, String deploymentId, boolean cascade) {
        guarded.run(
                engine,
                priority,
                "delete-deployment",
                () -> guarded.writeClient(engine)
                        .delete()
                        .uri(uri -> uri.path("/repository/deployments/{id}")
                                .queryParam("cascade", cascade)
                                .build(deploymentId))
                        .retrieve()
                        .toBodilessEntity());
    }
}
