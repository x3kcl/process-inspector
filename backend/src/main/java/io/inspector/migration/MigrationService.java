package io.inspector.migration;

import io.github.resilience4j.bulkhead.BulkheadFullException;
import io.github.resilience4j.circuitbreaker.CallNotPermittedException;
import io.inspector.action.ActionResult;
import io.inspector.action.EngineRejectedException;
import io.inspector.action.GuardRefusedException;
import io.inspector.action.OutcomeUnknownException;
import io.inspector.action.TicketPolicy;
import io.inspector.audit.AuditEntry;
import io.inspector.audit.AuditOutcome;
import io.inspector.audit.AuditService;
import io.inspector.audit.ProtectionGuard;
import io.inspector.client.ExecutionPage;
import io.inspector.client.ExecutionRecord;
import io.inspector.client.ForwardedActor;
import io.inspector.client.GuardedCaller.CallPriority;
import io.inspector.client.ProcessApiClient;
import io.inspector.client.ProcessDefinitionPage;
import io.inspector.client.ProcessDefinitionRecord;
import io.inspector.client.ProcessInstancePage;
import io.inspector.client.ProcessInstanceQuery;
import io.inspector.client.ProcessInstanceRecord;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.config.InspectorProperties.EngineEnvironment;
import io.inspector.config.InspectorProperties.EngineMode;
import io.inspector.registry.EngineCapabilities;
import io.inspector.registry.EngineRegistry;
import io.inspector.security.RbacAuthorizer;
import io.inspector.security.Role;
import io.inspector.security.reauth.DangerousActionReauthGate;
import io.inspector.surgery.BpmnStructure;
import io.inspector.surgery.BpmnStructureService;
import java.net.ConnectException;
import java.net.http.HttpConnectTimeoutException;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Supplier;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.stereotype.Service;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClientResponseException;

/**
 * Instance migration (SPEC §5 tier-3 "Migrate instance") — move a running instance forward to
 * another deployed version of the SAME process key, without terminate+restart. Clones the
 * {@link io.inspector.surgery.FlowSurgeryService} rail order (RBAC → capability → writable →
 * server-fresh restatement → target resolution → protection → reason → typed confirm → fail-closed
 * audit → ONE engine call, never retried → honest close-out) and its BFF-simulation honesty.
 *
 * <p><b>P0 spike (2026-07-09):</b> up to Flowable 7.2 the REST API exposes NO migration validator,
 * only the execute route {@code POST /runtime/process-instances/{id}/migrate} (document field
 * {@code activityMappings}). So the "preview" is a BFF static auto-map check ({@link
 * MigrationDiff}), an explicit Inspector estimate. On 8.0+ the engine's validator is asked too,
 * as advice ({@link EngineMigrationValidation}, #968). Execute is the one engine call that moves
 * anything; the engine's verbatim apply-time rejection is the ground truth.
 */
@Service
public class MigrationService {

    public static final String MIGRATE_ACTION = "migrate-instance";
    private static final int TIER = 3;
    private static final int CHILD_COUNT_CAP_PROBE = 1;
    private static final int EXECUTION_FETCH_CAP = 200;

    private final EngineRegistry registry;
    private final ProcessApiClient client;
    private final BpmnStructureService structures;
    private final RbacAuthorizer rbac;
    private final AuditService audit;
    private final ProtectionGuard protectionGuard;
    private final TicketPolicy ticketPolicy;
    private final DangerousActionReauthGate reauth;

    public MigrationService(
            EngineRegistry registry,
            ProcessApiClient client,
            BpmnStructureService structures,
            RbacAuthorizer rbac,
            AuditService audit,
            ProtectionGuard protectionGuard,
            TicketPolicy ticketPolicy,
            DangerousActionReauthGate reauth) {
        this.registry = registry;
        this.client = client;
        this.structures = structures;
        this.rbac = rbac;
        this.audit = audit;
        this.protectionGuard = protectionGuard;
        this.ticketPolicy = ticketPolicy;
        this.reauth = reauth;
    }

    /* --------------------------------- preview (S1) --------------------------------- */

    /**
     * The static pre-check: run every BLOCKING guard against live state, resolve+pin the target,
     * classify the instance's active activities against the target model. Read-only — no audit row
     * (mirrors {@code previewChangeState}). Execute re-plans server-fresh and never trusts a
     * previously issued preview.
     */
    public MigrationPreview preview(String engineId, String instanceId, MigrationRequest request, Authentication auth) {
        MigrationPlan plan = plan(engineId, instanceId, request, auth);
        EngineMigrationValidation validation = EngineMigrationValidation.of(
                client,
                registry.healthOf(engineId).capabilities(),
                plan.engine(),
                CallPriority.INTERACTIVE,
                instanceId,
                plan.document());
        return new MigrationPreview(
                engineId,
                instanceId,
                plan.fromDefinitionId(),
                plan.fromKey(),
                plan.fromVersion(),
                plan.target().definitionId(),
                plan.target().version(),
                validation.validated(),
                plan.executable(),
                plan.activities(),
                plan.instanceFindings(),
                plan.targetActivities(),
                plan.activityStateDigest(),
                plan.childCount(),
                "POST",
                "/runtime/process-instances/" + instanceId + "/migrate",
                plan.restBody(),
                plan.summary(),
                validation.banner(),
                validation.messages());
    }

    /* --------------------------------- execute (S2) --------------------------------- */

    /**
     * The one real engine call, through the full tier-3 rails. Re-plans server-fresh, asserts the
     * §5 compare-and-set (the instance has not moved since the operator previewed), then protection
     * → reason → prod typed-confirm → fail-closed audit → ONE {@code migrate} POST, never retried.
     * The engine either applies it (200 — we re-read and record the observed definition to prove
     * the move landed) or rejects the WHOLE document atomically with a verbatim message that closes
     * the audit as {@code failed}; a post-dispatch timeout is {@code unknown}, never re-fired.
     */
    public ActionResult execute(String engineId, String instanceId, MigrationRequest request, Authentication auth) {
        return execute(engineId, instanceId, request, auth, true);
    }

    /**
     * Bulk item (#496): skips re-auth and the business-key token, which the bulk submit
     * discharged once (typed COUNT on prod). Every other rail, CAS included, runs per item.
     */
    public ActionResult executeBulkItem(
            String engineId, String instanceId, MigrationRequest request, Authentication auth) {
        return execute(engineId, instanceId, request, auth, false);
    }

    private ActionResult execute(
            String engineId, String instanceId, MigrationRequest request, Authentication auth, boolean interactive) {
        MigrationPlan plan = plan(engineId, instanceId, request, auth);
        EngineConfig engine = plan.engine();

        // Dangerous-set freshness (IDP-SECURITY.md §5, R-SAFE-07 / #295): migrate is not an
        // ActionVerb, so this is its tier-3 gate — after plan(), before the confirm token (never
        // inside plan(), which preview() shares). A bulk item skips it: the submit ran it once.
        if (interactive) {
            reauth.enforce(auth);
        }

        assertNotMovedSincePreview(plan, request);
        // #172: dual-scope — plan() already resolved fromKey, so definition protection is free here.
        protectionGuard.requireUnprotectedOrAdmin(auth, engine.id(), instanceId, plan.fromKey(), MIGRATE_ACTION);
        String reason = requireReason(request.reason());
        String ticketId = ticketPolicy.validate(request.ticketId(), engine.environment());
        if (interactive) {
            requireConfirmToken(engine, plan, request.confirmToken());
        }
        requireExecutable(plan);

        AuditEntry entry = audit.beginPending(
                auth.getName(),
                engineId,
                blankToNull(engine.tenantId()),
                instanceId,
                MIGRATE_ACTION,
                reason,
                ticketId,
                plan.auditPayload(),
                engine.auditPayloadOrDefault());

        dispatchAudited(entry, engineId, () -> {
            client.migrateInstance(engine, CallPriority.INTERACTIVE, instanceId, plan.document());
            return null;
        });

        String observedDefinitionId = observedDefinitionId(engine, instanceId);
        audit.close(
                entry,
                AuditOutcome.ok,
                200,
                "{\"observedProcessDefinitionId\":\"" + observedDefinitionId + "\"}",
                true);
        return new ActionResult(
                entry.getId(), entry.getCorrelationId(), "ok", 200, plan.deltaStatement(observedDefinitionId));
    }

    /* ------------------------- the shared server-fresh plan ------------------------- */

    private MigrationPlan plan(String engineId, String instanceId, MigrationRequest request, Authentication auth) {
        EngineConfig engine = registry.require(engineId);
        requireMigrateRole(auth, engine);
        requireMigrationCapability(engine);
        requireWritableEngine(engine);

        ProcessInstanceRecord instance = restateRunningInstance(engine, instanceId);
        String fromDefinitionId = String.valueOf(instance.processDefinitionId());
        String fromKey = definitionKeyOf(fromDefinitionId);
        int fromVersion = definitionVersionOf(fromDefinitionId);
        String fromTenant = instance.tenantId();
        String businessKey = instance.businessKey();
        // §5 CAS, definition half, before target resolution (else a moved one reads same-version-target).
        String expectedFrom = blankToNull(request.expectedFromDefinitionId());
        if (expectedFrom != null && !expectedFrom.equals(fromDefinitionId)) {
            throw new GuardRefusedException(
                    HttpStatus.CONFLICT,
                    "instance-moved-since-preview",
                    "Instance " + instanceId + " is now on definition " + fromDefinitionId + ", not the " + expectedFrom
                            + " you previewed — re-preview and approve the current state. Nothing happened.");
        }

        MigrationPlan.ResolvedTarget target = resolveTarget(engine, request, fromKey, fromVersion, fromTenant);
        List<MigrationMapping> overrides = validatedOverrides(request.mappingsOrEmpty());

        List<ActivityDiffEntry> activities;
        List<MigrationPreview.TargetActivity> targetActivities;
        List<String> activeActivityIds;
        int childCount;
        try {
            BpmnStructure sourceModel = structures.structureOf(engine, fromDefinitionId);
            BpmnStructure targetModel = structures.structureOf(engine, target.definitionId());
            activeActivityIds = activeActivityIds(engine, instanceId);
            activities = MigrationDiff.diff(
                    MigrationDiff.of(sourceModel), MigrationDiff.of(targetModel), activeActivityIds, overrides);
            targetActivities = targetModel.flowNodes().stream()
                    .map(n -> new MigrationPreview.TargetActivity(n.id(), n.name(), n.type()))
                    .toList();
            childCount = callActivityChildCount(engine, instanceId);
        } catch (CallNotPermittedException | BulkheadFullException | ResourceAccessException e) {
            throw preFlightRefusal(engine, e);
        }

        return new MigrationPlan(
                engine,
                instanceId,
                fromDefinitionId,
                fromKey,
                fromVersion,
                businessKey,
                target,
                overrides,
                activities,
                targetActivities,
                ActivityStateDigest.of(activeActivityIds),
                childCount);
    }

    /**
     * Decision P0-4: the compare-and-set that binds preview to execute. BOTH assertions are
     * MANDATORY — execute must carry the {@code fromDefinitionId} and {@code activityStateDigest}
     * the preview returned (the frontend echoes them back), so an operator can never migrate under
     * a stale approval. Both are needed: the digest catches a token move; the definition id catches
     * a same-token-set migration to a different version between preview and execute (the digest
     * alone would miss it). Refuse 400 if either is absent (no blind execute), 409 if either
     * diverges (the instance moved).
     */
    private void assertNotMovedSincePreview(MigrationPlan plan, MigrationRequest request) {
        if (blankToNull(request.expectedFromDefinitionId()) == null
                || blankToNull(request.expectedActivityStateDigest()) == null) {
            throw new GuardRefusedException(
                    HttpStatus.BAD_REQUEST,
                    "preview-required",
                    "Migration execute must carry the fromDefinitionId and activityStateDigest from a fresh preview"
                            + " (the compare-and-set that proves the instance hasn't moved). Preview first. Nothing"
                            + " happened.");
        }
        // The definition half already ran in plan(), before target resolution.
        if (!request.expectedActivityStateDigest().equals(plan.activityStateDigest())) {
            throw new GuardRefusedException(
                    HttpStatus.CONFLICT,
                    "instance-moved-since-preview",
                    "Instance " + plan.instanceId() + " token position changed since you previewed — re-preview and"
                            + " approve the current state. Nothing happened.");
        }
    }

    /**
     * The two refusals the estimate performs, neither of them a prediction of the engine's verdict.
     *
     * <ol>
     *   <li>{@code scope-collapse-token-loss} (§14.11) — a dissolving scope holds two or more live
     *       tokens. Measured on 6.8.0 and 7.1.0: the engine keeps exactly ONE, ends the rest
     *       silently and returns <b>200</b>. Because the engine reports success, re-lock decision
     *       10's atomic-rejection backstop cannot fire, so this is the one place the destruction
     *       can be caught at all. Checked FIRST: it is unresolvable, while an unmapped activity has
     *       an operator remedy.
     *   <li>{@code unmapped-activities} (§14.0 P14-D) — a token-holding activity with no
     *       counterpart id and no operator mapping leaves the BFF with <em>nothing sendable</em>.
     * </ol>
     *
     * <p>Advisory findings — including the two blocker→warning downgrades §14 calibrated live
     * ({@code ACTIVE_SCOPE_REMOVED} in its single-token form, {@code BOUNDARY_SUBSCRIPTION_REMOVED})
     * — never reach this method.
     */
    private void requireExecutable(MigrationPlan plan) {
        List<String> lossyScopes = plan.idsWithFinding(MigrationFinding.Code.SCOPE_COLLAPSE_TOKEN_LOSS);
        if (!lossyScopes.isEmpty()) {
            throw new GuardRefusedException(
                    HttpStatus.UNPROCESSABLE_ENTITY,
                    "scope-collapse-token-loss",
                    "Cannot migrate: the subprocess scope(s) " + lossyScopes + " disappear in the target version"
                            + " while more than one live token is inside. The engine would return 200 and keep"
                            + " exactly one of those tokens, ending the others silently — no error, no delete"
                            + " reason, no audit trail — which can park this instance forever at a join whose"
                            + " sibling branch no longer exists. A target mapping cannot fix it (it only changes"
                            + " which token survives). Nothing happened.");
        }
        List<String> flagged = plan.idsWithFinding(MigrationFinding.Code.UNMAPPED_ACTIVE_ACTIVITY);
        if (!flagged.isEmpty()) {
            throw new GuardRefusedException(
                    HttpStatus.UNPROCESSABLE_ENTITY,
                    "unmapped-activities",
                    "Cannot migrate: " + flagged + " have no target mapping — the engine would reject the whole"
                            + " document. Supply a mapping for each and re-preview. Nothing happened.");
        }
        // Fail-closed backstop: a future BLOCKER_ADVICE code with no branch above must still refuse
        // rather than silently execute a plan the preview rendered as blocked.
        List<String> unhandled = plan.activities().stream()
                .filter(ActivityDiffEntry::isBlocker)
                .map(ActivityDiffEntry::fromActivityId)
                .toList();
        if (!unhandled.isEmpty()) {
            throw new GuardRefusedException(
                    HttpStatus.UNPROCESSABLE_ENTITY,
                    "blocked-estimate",
                    "Cannot migrate: " + unhandled + " carry a blocking pre-check finding. Nothing happened.");
        }
    }

    /* ------------------------------- target resolution ------------------------------- */

    /**
     * Resolve the operator's target selector to a concrete, PINNED {@code toProcessDefinitionId}:
     * an explicit id wins; else a specific version of the instance's key; else the latest. Same
     * key required (cross-key → 422), deployed, different version (same version → 409 no-op), same
     * tenant (cross-tenant → 422). All slice-1 scope boundaries.
     */
    private MigrationPlan.ResolvedTarget resolveTarget(
            EngineConfig engine, MigrationRequest request, String fromKey, int fromVersion, String fromTenant) {
        ProcessDefinitionRecord targetDef;
        try {
            if (request.toDefinitionId() != null && !request.toDefinitionId().isBlank()) {
                targetDef = client.getProcessDefinition(engine, CallPriority.INTERACTIVE, request.toDefinitionId());
            } else if (request.toVersion() != null) {
                targetDef = firstOrNull(client.listProcessDefinitionsByKey(
                        engine, CallPriority.INTERACTIVE, fromKey, request.toVersion(), 0, 1));
            } else {
                // Default target = the LATEST version (latest=true; a plain size=1 does NOT sort by version).
                targetDef = firstOrNull(client.latestProcessDefinitionByKey(engine, CallPriority.INTERACTIVE, fromKey));
            }
        } catch (CallNotPermittedException | BulkheadFullException | ResourceAccessException e) {
            throw preFlightRefusal(engine, e);
        }
        if (targetDef == null) {
            throw new GuardRefusedException(
                    HttpStatus.NOT_FOUND,
                    "target-not-deployed",
                    "No matching target version of '" + fromKey + "' is deployed on '" + engine.id()
                            + "'. Nothing happened.");
        }
        String targetKey = targetDef.key();
        if (!fromKey.equals(targetKey)) {
            throw new GuardRefusedException(
                    HttpStatus.UNPROCESSABLE_ENTITY,
                    "cross-key-migration",
                    "Target definition '" + targetKey + "' has a different process key than the instance ('" + fromKey
                            + "') — cross-key migration is out of scope. Nothing happened.");
        }
        String targetTenant = targetDef.tenantId();
        if (!tenantsMatch(fromTenant, targetTenant)) {
            throw new GuardRefusedException(
                    HttpStatus.UNPROCESSABLE_ENTITY,
                    "cross-tenant-migration",
                    "Target definition is in tenant '" + targetTenant + "' but the instance is in '" + fromTenant
                            + "' — cross-tenant migration is out of scope. Nothing happened.");
        }
        int targetVersion = targetDef.version();
        if (targetVersion == fromVersion) {
            throw new GuardRefusedException(
                    HttpStatus.CONFLICT,
                    "same-version-target",
                    "The instance already runs version " + fromVersion + " of '" + fromKey
                            + "' — migrating to the same version is a no-op. Nothing happened.");
        }
        return new MigrationPlan.ResolvedTarget(targetDef.id(), targetVersion);
    }

    /* --------------------------------- guards (cloned) --------------------------------- */

    private void requireMigrateRole(Authentication auth, EngineConfig engine) {
        // Tier-3: ADMIN floor, UNCONDITIONAL every environment (typed-confirm is the prod
        // escalation, not a role change). Decision P0/Q7.
        if (!rbac.hasRoleOn(auth, Role.ADMIN, engine.id())) {
            throw new GuardRefusedException(
                    HttpStatus.FORBIDDEN,
                    "rbac-denied",
                    "'" + MIGRATE_ACTION + "' (tier " + TIER + ") requires ADMIN on engine '" + engine.id()
                            + "' (every environment).");
        }
    }

    private void requireMigrationCapability(EngineConfig engine) {
        EngineCapabilities capabilities = registry.healthOf(engine.id()).capabilities();
        if (capabilities == null) {
            throw new GuardRefusedException(
                    HttpStatus.CONFLICT,
                    "capability-unknown",
                    "Engine '" + engine.id() + "' has not answered a health probe yet — migration support"
                            + " (Flowable ≥ 6.5) is unverified, so the call is refused rather than sent blind.");
        }
        if (!capabilities.migration()) {
            throw new GuardRefusedException(
                    HttpStatus.CONFLICT,
                    "capability-unavailable",
                    "Engine '" + engine.id() + "' runs a Flowable version without process migration"
                            + " (requires ≥ 6.5) — refused in the BFF, never a confusing engine 404.");
        }
    }

    private void requireWritableEngine(EngineConfig engine) {
        if (!engine.enabled()) {
            throw new GuardRefusedException(
                    HttpStatus.CONFLICT,
                    "engine-disabled",
                    "Engine '" + engine.id() + "' is disabled in the registry.");
        }
        if (engine.modeOrDefault() == EngineMode.READ_ONLY) {
            throw new GuardRefusedException(
                    HttpStatus.FORBIDDEN,
                    "engine-read-only",
                    "Engine '" + engine.id() + "' is registered read-only (R-GOV-04) — '" + MIGRATE_ACTION
                            + "' is rejected.");
        }
    }

    private ProcessInstanceRecord restateRunningInstance(EngineConfig engine, String instanceId) {
        ProcessInstanceRecord instance;
        try {
            instance = client.getRuntimeProcessInstance(engine, CallPriority.INTERACTIVE, instanceId);
        } catch (CallNotPermittedException | BulkheadFullException | ResourceAccessException e) {
            throw preFlightRefusal(engine, e);
        }
        if (instance == null) {
            throw new GuardRefusedException(
                    HttpStatus.NOT_FOUND,
                    "instance-not-running",
                    "Instance " + instanceId + " is not running on '" + engine.id()
                            + "' (completed or deleted?) — migration needs live executions. Nothing happened.");
        }
        if (Boolean.TRUE.equals(instance.suspended())) {
            throw new GuardRefusedException(
                    HttpStatus.CONFLICT,
                    "instance-suspended",
                    "Instance " + instanceId + " is SUSPENDED — activate it first (the 'activate' action), then"
                            + " retry the migration. Nothing happened.");
        }
        return instance;
    }

    /** Tier-3 reason discipline: ALWAYS required, ≥10 chars, every environment. */
    private static String requireReason(String reason) {
        String normalized = blankToNull(reason);
        if (normalized == null) {
            throw new GuardRefusedException(
                    HttpStatus.BAD_REQUEST,
                    "reason-required",
                    "'" + MIGRATE_ACTION + "' (tier " + TIER + ") always requires a reason of at least 10 characters.");
        }
        if (normalized.length() < 10) {
            throw new GuardRefusedException(
                    HttpStatus.BAD_REQUEST, "reason-too-short", "The reason must be at least 10 characters.");
        }
        return normalized;
    }

    /** Prod tier-3 escalation: type the instance's business key (or id) to confirm (SPEC §6). */
    private void requireConfirmToken(EngineConfig engine, MigrationPlan plan, String provided) {
        if (engine.environment() != EngineEnvironment.PROD) {
            return;
        }
        boolean hasBusinessKey = plan.businessKey() != null;
        String expected = hasBusinessKey ? plan.businessKey() : plan.instanceId();
        String tokenName = hasBusinessKey ? "business key" : "instance id";
        if (!expected.equals(provided)) {
            throw new GuardRefusedException(
                    HttpStatus.BAD_REQUEST,
                    "confirm-token-mismatch",
                    "Migration on a PROD engine is irreversible: type the " + tokenName + " (\"" + expected
                            + "\") to confirm. Nothing happened.");
        }
    }

    /* ------------------------------ engine reads / dispatch ------------------------------ */

    /** Active activity ids WITH repeats (one per active execution) — feeds the diff + the digest. */
    private List<String> activeActivityIds(EngineConfig engine, String instanceId) {
        ExecutionPage executions =
                client.listExecutions(engine, CallPriority.INTERACTIVE, instanceId, EXECUTION_FETCH_CAP);
        if (executions.total() > EXECUTION_FETCH_CAP) {
            // A partial view of the active token set would make the diff + digest a lie (missed
            // flagged activities, an unstable CAS). Refuse rather than estimate on truncated data
            // (the restart-as-new "partial copy would be a lie" precedent).
            throw new GuardRefusedException(
                    HttpStatus.UNPROCESSABLE_ENTITY,
                    "instance-too-large",
                    "Instance " + instanceId + " has " + executions.total() + " active executions — beyond the "
                            + EXECUTION_FETCH_CAP + " the pre-check can analyze. A partial migration analysis would be"
                            + " misleading; nothing happened.");
        }
        List<String> active = new ArrayList<>();
        for (ExecutionRecord execution : executions.dataOrEmpty()) {
            String activityId = execution.activityId();
            if (activityId != null) {
                active.add(activityId);
            }
        }
        return active;
    }

    /** Count child instances (call activities) — they are NOT migrated (§3.7 blast-radius). */
    private int callActivityChildCount(EngineConfig engine, String instanceId) {
        var body = ProcessInstanceQuery.builder()
                .superProcessInstanceId(instanceId)
                .size(CHILD_COUNT_CAP_PROBE);
        ProcessInstancePage page = client.queryRuntimeProcessInstances(engine, CallPriority.INTERACTIVE, body.build());
        return page != null ? (int) page.total() : 0;
    }

    /** Re-read the instance to PROVE the migration landed — record the observed definition id. */
    private String observedDefinitionId(EngineConfig engine, String instanceId) {
        try {
            ProcessInstanceRecord instance =
                    client.getRuntimeProcessInstance(engine, CallPriority.INTERACTIVE, instanceId);
            return instance != null ? instance.processDefinitionId() : "(instance ended)";
        } catch (RuntimeException e) {
            return "(unverified)";
        }
    }

    /** The ONE engine call with the M4 outcome discipline — never retried, honest close-out. */
    private <T> T dispatchAudited(AuditEntry entry, String engineId, Supplier<T> call) {
        // Forward the acting human (== this audit row's actor) on the dispatching thread, so an
        // identity-forwarding engine sees it (M4-CLOSEOUT §2 / D2a). Cleared in finally.
        ForwardedActor.set(entry.forwardedIdentity());
        try {
            return call.get();
        } catch (CallNotPermittedException | BulkheadFullException e) {
            audit.close(entry, AuditOutcome.failed, null, "refused: circuit open / bulkhead full", false);
            throw new GuardRefusedException(
                    HttpStatus.SERVICE_UNAVAILABLE,
                    "engine-shedding-load",
                    "Engine '" + engineId + "' is shedding load (circuit open) — the migration was not sent.");
        } catch (RestClientResponseException e) {
            // The engine rejected the whole document ATOMICALLY (nothing migrated) — surface its
            // verbatim message; this apply-time error is the only engine-authoritative validation.
            String body = e.getResponseBodyAsString();
            audit.close(entry, AuditOutcome.failed, e.getStatusCode().value(), body, false);
            throw new EngineRejectedException(entry.getId(), e.getStatusCode().value(), body);
        } catch (ResourceAccessException e) {
            if (notDispatched(e)) {
                audit.close(entry, AuditOutcome.failed, null, "engine unreachable: " + e.getMessage(), false);
                throw new GuardRefusedException(
                        HttpStatus.BAD_GATEWAY,
                        "engine-unreachable",
                        "Engine '" + engineId + "' is unreachable — the migration was not sent.");
            }
            // Timed out AFTER dispatch: migrate is non-idempotent — UNKNOWN, never re-fired (Verify-now).
            audit.close(entry, AuditOutcome.unknown, null, "no answer within write budget: " + e.getMessage(), false);
            throw new OutcomeUnknownException(entry.getId(), e);
        } finally {
            ForwardedActor.clear();
        }
    }

    /* ------------------------------------ helpers ------------------------------------ */

    private List<MigrationMapping> validatedOverrides(List<MigrationMapping> mappings) {
        List<MigrationMapping> valid = new ArrayList<>();
        for (MigrationMapping mapping : mappings) {
            try {
                mapping.form(); // throws IllegalArgumentException on a malformed shape
            } catch (IllegalArgumentException e) {
                throw new GuardRefusedException(HttpStatus.BAD_REQUEST, "invalid-mapping", e.getMessage());
            }
            valid.add(mapping);
        }
        return valid;
    }

    private static ProcessDefinitionRecord firstOrNull(ProcessDefinitionPage page) {
        List<ProcessDefinitionRecord> rows = page != null ? page.dataOrEmpty() : List.of();
        return rows.isEmpty() ? null : rows.get(0);
    }

    private static String definitionKeyOf(String definitionId) {
        return definitionId.split(":", 2)[0];
    }

    private static int definitionVersionOf(String definitionId) {
        return Integer.parseInt(definitionId.split(":", 3)[1]);
    }

    private static boolean tenantsMatch(String a, String b) {
        return blankToNull(a) == null ? blankToNull(b) == null : a.equals(b);
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value;
    }

    private static boolean notDispatched(ResourceAccessException e) {
        for (Throwable t = e.getCause(); t != null; t = t.getCause()) {
            if (t instanceof HttpConnectTimeoutException || t instanceof ConnectException) {
                return true;
            }
        }
        return false;
    }

    /** Open breaker / full bulkhead ⇒ {@code engine-shedding-load}: the bulk runner pauses on it (R-SEM-11). */
    private static GuardRefusedException preFlightRefusal(EngineConfig engine, RuntimeException e) {
        if (e instanceof CallNotPermittedException || e instanceof BulkheadFullException) {
            return new GuardRefusedException(
                    HttpStatus.SERVICE_UNAVAILABLE,
                    "engine-shedding-load",
                    "Engine '" + engine.id() + "' is shedding load (circuit open) — the migration was not sent.");
        }
        return engineUnreachablePreFlight(engine);
    }

    private static GuardRefusedException engineUnreachablePreFlight(EngineConfig engine) {
        return new GuardRefusedException(
                HttpStatus.BAD_GATEWAY,
                "engine-unreachable",
                "Engine '" + engine.id() + "' did not answer the pre-flight read — the action was not sent.");
    }
}
