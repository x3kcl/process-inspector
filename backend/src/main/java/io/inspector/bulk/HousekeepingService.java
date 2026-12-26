package io.inspector.bulk;

import io.inspector.action.ActionVerb;
import io.inspector.audit.AuditService;
import io.inspector.audit.ProtectedDefinition;
import io.inspector.audit.ProtectedDefinitionRepository;
import io.inspector.client.CaseInstancePage;
import io.inspector.client.CmmnApiClient;
import io.inspector.client.GuardedCaller.CallPriority;
import io.inspector.client.ProcessApiClient;
import io.inspector.client.ProcessInstancePage;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.config.InspectorProperties.EngineEnvironment;
import io.inspector.registry.EngineRegistry;
import io.inspector.security.RbacAuthorizer;
import io.inspector.security.Role;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.stereotype.Service;

/**
 * Delete completed engine history (#488). Resolution is server-side and re-run at submit.
 * Per-id DELETE, not the id-list bulk route: that route has no per-item body.
 */
@Service
public class HousekeepingService {

    private static final int PAGE = 50;
    private static final int SAMPLE = 20;

    private final ProcessApiClient flowable;
    private final CmmnApiClient cmmn;
    private final BulkJobService bulk;
    private final EngineRegistry registry;
    private final RbacAuthorizer rbac;
    private final ProtectedDefinitionRepository protectedDefinitions;
    private final AuditService audit;
    private final List<String> heldKeys;
    private final List<String> heldBusinessKeys;

    public HousekeepingService(
            ProcessApiClient flowable,
            CmmnApiClient cmmn,
            BulkJobService bulk,
            EngineRegistry registry,
            RbacAuthorizer rbac,
            ProtectedDefinitionRepository protectedDefinitions,
            AuditService audit,
            @Value("${inspector.housekeeping.held-definition-keys:}") String heldKeys,
            @Value("${inspector.housekeeping.held-business-keys:}") String heldBusinessKeys) {
        this.flowable = flowable;
        this.cmmn = cmmn;
        this.bulk = bulk;
        this.registry = registry;
        this.rbac = rbac;
        this.protectedDefinitions = protectedDefinitions;
        this.audit = audit;
        this.heldKeys = split(heldKeys);
        this.heldBusinessKeys = split(heldBusinessKeys);
    }

    public BulkDtos.HistoryPreview preview(BulkDtos.HistoryDeleteRequest request, Authentication auth) {
        Resolved resolved = resolve(request, auth);
        Map<String, Long> counts =
                resolved.hits().stream().collect(Collectors.groupingBy(Hit::engineId, Collectors.counting()));
        List<BulkDtos.HistoryEngineCount> perEngine = resolved.engines().stream()
                .map(engine -> new BulkDtos.HistoryEngineCount(
                        engine.id(),
                        engine.name(),
                        engine.environment().name().toLowerCase(Locale.ROOT),
                        counts.getOrDefault(engine.id(), 0L)))
                .toList();
        boolean prodMatched = resolved.engines().stream()
                .anyMatch(engine -> engine.environment() == EngineEnvironment.PROD && counts.containsKey(engine.id()));
        List<Hit> first = resolved.hits().stream().limit(SAMPLE).toList();
        return new BulkDtos.HistoryPreview(
                resolved.hits().size(),
                resolved.capped(),
                resolved.prod(),
                first.stream().map(Hit::id).toList(),
                prodMatched,
                perEngine,
                first.stream()
                        .map(hit -> new BulkDtos.HistorySample(hit.engineId(), hit.id(), hit.businessKey()))
                        .toList());
    }

    public BulkDtos.BulkJobDto submit(BulkDtos.HistoryDeleteRequest request, Authentication auth) {
        if (request.reason() == null
                || request.reason().isBlank()
                || request.reason().trim().length() < 10) {
            throw BulkFilterResolution.refuse(
                    HttpStatus.BAD_REQUEST, "reason-too-short", "The reason must be at least 10 characters.");
        }
        Resolved resolved = resolve(request, auth);
        if (resolved.capped()) {
            throw BulkFilterResolution.refuse(
                    HttpStatus.BAD_REQUEST,
                    "history-capped",
                    "More than " + BulkJob.FILTER_ITEM_CAP
                            + " instances match. Narrow the definition or the end date. Nothing happened.");
        }
        if (resolved.hits().isEmpty()) {
            throw BulkFilterResolution.refuse(
                    HttpStatus.CONFLICT, "filter-drained", "No finished instances match. Nothing happened.");
        }
        if (resolved.prod()) {
            if (request.confirmedCount() == null) {
                throw BulkFilterResolution.refuse(
                        HttpStatus.BAD_REQUEST,
                        "bulk-destructive-confirm-count-required",
                        "This scope includes a PRODUCTION engine — type the count ("
                                + resolved.hits().size() + "). Nothing happened.");
            }
            if (request.confirmedCount() != resolved.hits().size()) {
                throw new BulkCountDriftException(
                        request.confirmedCount(), resolved.hits().size());
            }
        }
        ActionVerb verb = resolved.cases() ? ActionVerb.DELETE_CASE_HISTORY : ActionVerb.DELETE_HISTORY;
        List<BulkDtos.BulkTarget> items = resolved.hits().stream()
                .map(hit -> new BulkDtos.BulkTarget(hit.engineId(), hit.id(), null))
                .toList();
        String businessKey = blank(request.businessKey());
        Map<String, Object> criteria = new LinkedHashMap<>();
        criteria.put("finishedBefore", request.finishedBefore());
        criteria.put("definitionKey", String.valueOf(request.definitionKey()));
        if (businessKey != null) {
            criteria.put("businessKey", businessKey);
            criteria.put("businessKeyPrefix", Boolean.TRUE.equals(request.businessKeyPrefix()));
        }
        return bulk.submitHousekeeping(
                new BulkDtos.BulkSubmitRequest(verb.path(), request.reason().trim(), request.ticketId(), null, items),
                auth,
                criteria,
                "history " + request.definitionKey() + " before " + request.finishedBefore());
    }

    private Resolved resolve(BulkDtos.HistoryDeleteRequest request, Authentication auth) {
        Instant finishedBefore = parseBefore(request.finishedBefore());
        boolean cases = "cmmn".equalsIgnoreCase(request.scope());
        List<EngineConfig> engines = engines(request.engineIds());
        boolean prod = engines.stream().anyMatch(engine -> engine.environment() == EngineEnvironment.PROD);
        if (prod && (request.definitionKey() == null || request.definitionKey().isBlank())) {
            throw BulkFilterResolution.refuse(
                    HttpStatus.BAD_REQUEST,
                    "history-key-required",
                    "A definition key is required when a PRODUCTION engine is in scope. Nothing happened.");
        }
        for (EngineConfig engine : engines) {
            if (!rbac.hasRoleOn(auth, Role.ADMIN, engine.id())) {
                throw BulkFilterResolution.refuse(
                        HttpStatus.FORBIDDEN,
                        "bulk-destructive-rbac-denied",
                        "ADMIN on engine '" + engine.id() + "' is required. Nothing happened.");
            }
        }
        String key = blank(request.definitionKey());
        if (key != null && heldKeys.contains(key)) {
            refuseHeld(auth, key, null);
        }
        if (key != null) {
            for (EngineConfig engine : engines) {
                if (protectedDefinitions.existsById(new ProtectedDefinition.Key(engine.id(), key))) {
                    throw BulkFilterResolution.refuse(
                            HttpStatus.CONFLICT,
                            "definition-protected",
                            "Definition '" + key + "' is protected on '" + engine.id() + "'. Nothing happened.");
                }
            }
        }
        String businessKey = blank(request.businessKey());
        boolean prefix = businessKey != null && Boolean.TRUE.equals(request.businessKeyPrefix());
        String exactFilter = prefix ? null : businessKey;
        String likeFilter = prefix ? businessKey + "%" : null;
        List<Hit> hits = new ArrayList<>();
        boolean capped = false;
        String before = finishedBefore
                .truncatedTo(java.time.temporal.ChronoUnit.SECONDS)
                .toString();
        for (EngineConfig engine : engines) {
            int start = 0;
            boolean otherKeys = false;
            // Goes on when the cap is full: the matches of a later engine must show as capped.
            while (!capped) {
                FinishedPage page = cases
                        ? FinishedPage.ofCases(cmmn.listFinishedCases(
                                engine, CallPriority.HOUSEKEEPING, key, exactFilter, likeFilter, before, start, PAGE))
                        : FinishedPage.ofProcesses(flowable.listFinishedProcesses(
                                engine, CallPriority.HOUSEKEEPING, key, exactFilter, likeFilter, before, start, PAGE));
                List<Finished> rows = page.rows();
                if (rows.isEmpty()) {
                    break;
                }
                for (Finished row : rows) {
                    if (row.endTime() == null) {
                        continue;
                    }
                    if (!versionMatches(row.definitionId(), key, request.definitionVersion())) {
                        continue;
                    }
                    // Some engines ignore businessKeyLike in silence, and '_' is a wildcard there.
                    if (!businessKeyMatches(row.businessKey(), businessKey, prefix)) {
                        otherKeys = true;
                        continue;
                    }
                    if (heldBusiness(row.businessKey())) {
                        refuseHeld(auth, key, row.businessKey());
                    }
                    String id = row.id();
                    if (id == null) {
                        continue;
                    }
                    if (hits.size() == BulkJob.FILTER_ITEM_CAP) {
                        capped = true;
                        break;
                    }
                    hits.add(new Hit(engine.id(), id, row.businessKey()));
                }
                start += rows.size();
                if (page.total() <= start) {
                    break;
                }
                // The engine did not narrow by the key: do not read its whole history.
                if (otherKeys && start >= BulkJob.FILTER_ITEM_CAP) {
                    capped = true;
                }
            }
        }
        return new Resolved(hits, engines, capped, prod, cases);
    }

    private void refuseHeld(Authentication auth, String key, String businessKey) {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("definitionKey", key);
        payload.put("businessKey", businessKey);
        audit.recordConfigEvent("history-hold-refused", auth.getName(), false, payload);
        throw BulkFilterResolution.refuse(
                HttpStatus.CONFLICT,
                "history-held",
                "A housekeeping hold covers this definition or business key. Nothing happened.");
    }

    private List<EngineConfig> engines(List<String> ids) {
        if (ids == null || ids.isEmpty()) {
            return registry.all();
        }
        return ids.stream().map(registry::require).toList();
    }

    private static Instant parseBefore(String raw) {
        if (raw == null || raw.isBlank()) {
            throw BulkFilterResolution.refuse(
                    HttpStatus.BAD_REQUEST,
                    "finished-before-required",
                    "An ended-before bound is required. Nothing happened.");
        }
        try {
            return Instant.parse(raw.trim());
        } catch (RuntimeException e) {
            throw BulkFilterResolution.refuse(
                    HttpStatus.BAD_REQUEST, "finished-before-invalid", "finishedBefore must be an ISO-8601 instant.");
        }
    }

    private boolean heldBusiness(String businessKey) {
        if (businessKey == null) {
            return false;
        }
        for (String pattern : heldBusinessKeys) {
            if (pattern.endsWith("*") && businessKey.startsWith(pattern.substring(0, pattern.length() - 1))) {
                return true;
            }
            if (pattern.equals(businessKey)) {
                return true;
            }
        }
        return false;
    }

    /** One finished row, process or case, reduced to what the sweep reads. */
    private record Finished(String id, String businessKey, String definitionId, Object endTime) {}

    private record FinishedPage(List<Finished> rows, long total) {
        static FinishedPage ofProcesses(ProcessInstancePage page) {
            if (page == null) {
                return new FinishedPage(List.of(), 0);
            }
            return new FinishedPage(
                    page.dataOrEmpty().stream()
                            .map(pi -> new Finished(pi.id(), pi.businessKey(), pi.processDefinitionId(), pi.endTime()))
                            .toList(),
                    page.total());
        }

        static FinishedPage ofCases(CaseInstancePage page) {
            if (page == null) {
                return new FinishedPage(List.of(), 0);
            }
            return new FinishedPage(
                    page.dataOrEmpty().stream()
                            .map(c -> new Finished(c.id(), c.businessKey(), c.caseDefinitionId(), c.endTime()))
                            .toList(),
                    page.total());
        }
    }

    private static boolean businessKeyMatches(String actual, String wanted, boolean prefix) {
        if (wanted == null) {
            return true;
        }
        return actual != null && (prefix ? actual.startsWith(wanted) : actual.equals(wanted));
    }

    private static boolean versionMatches(String id, String key, Integer version) {
        if (version == null) {
            return true;
        }
        if (id == null) {
            return false;
        }
        String prefix = (key == null ? "" : key) + ":" + version + ":";
        return id.startsWith(prefix);
    }

    private static String blank(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }

    private static List<String> split(String raw) {
        if (raw == null || raw.isBlank()) {
            return List.of();
        }
        List<String> out = new ArrayList<>();
        for (String part : raw.split(",")) {
            if (!part.isBlank()) {
                out.add(part.trim());
            }
        }
        return List.copyOf(out);
    }

    private record Hit(String engineId, String id, String businessKey) {}

    private record Resolved(List<Hit> hits, List<EngineConfig> engines, boolean capped, boolean prod, boolean cases) {}
}
