package io.inspector.aggregate;

import static io.inspector.aggregate.SearchService.likePattern;
import static io.inspector.aggregate.SearchService.notBlank;

import io.inspector.aggregate.SearchService.BffFilters;
import io.inspector.aggregate.SearchService.EngineSlice;
import io.inspector.aggregate.SearchService.Failure;
import io.inspector.aggregate.SearchService.PageWindow;
import io.inspector.client.ActivityInstanceRecord;
import io.inspector.client.GuardedCaller.CallPriority;
import io.inspector.client.JobPage;
import io.inspector.client.JobRecord;
import io.inspector.client.ProcessApiClient;
import io.inspector.client.ProcessApiClient.JobLaneKind;
import io.inspector.client.ProcessDefinitionPage;
import io.inspector.client.ProcessDefinitionRecord;
import io.inspector.client.ProcessInstancePage;
import io.inspector.client.ProcessInstanceQuery;
import io.inspector.client.ProcessInstanceRecord;
import io.inspector.client.TaskPage;
import io.inspector.client.TaskRecord;
import io.inspector.config.InspectorProperties;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.dto.InstanceStatusFlags;
import io.inspector.dto.ProcessInstanceRow;
import io.inspector.dto.SearchRequest;
import io.inspector.dto.SearchRequest.InstanceStatus;
import java.util.ArrayList;
import java.util.Collection;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/** Per-engine INVERTED and MIXED plans. Moved from {@link SearchService} (issue #475). */
final class SearchEnginePlan {

    private static final Logger log = LoggerFactory.getLogger(SearchService.class);

    /** No business key matches this; an engine that returns rows for it dropped the filter. */
    private static final String KEY_CANARY = "%__inspector_bkl_canary__%";

    private final ProcessApiClient flowable;
    private final InspectorProperties props;
    private final ExecutorService fanout;
    private final SearchService search;

    SearchEnginePlan(
            ProcessApiClient flowable, InspectorProperties props, ExecutorService fanout, SearchService search) {
        this.flowable = flowable;
        this.props = props;
        this.fanout = fanout;
        this.search = search;
    }

    EngineSlice searchOneEngine(
            EngineConfig engine,
            SearchRequest req,
            Set<InstanceStatus> wanted,
            BffFilters bff,
            Integer exhaustCap,
            PageWindow window,
            CallPriority priority) {
        boolean exactKeyCase = notBlank(req.businessKeyLike()) && keyCaseCounts(engine);
        int pageSize = Math.min(
                req.pageSize() != null && req.pageSize() > 0 ? req.pageSize() : engine.maxPageSizeOrDefault(),
                engine.maxPageSizeOrDefault());
        // Definition filter resolved ONCE per engine to concrete per-version ids (scan-leg
        // pushdown, ARCH §2.3). Null = unfiltered; an empty resolution — key not deployed
        // here, or the requested definitionVersion doesn't exist — is an honestly empty
        // slice, never an unfiltered scan.
        List<String> definitionIds = null;
        if (notBlank(req.processDefinitionKey())) {
            definitionIds = resolveDefinitionIds(engine, req.processDefinitionKey(), req.definitionVersion(), priority);
            if (definitionIds.isEmpty()) {
                return new EngineSlice(List.of(), 0, null, null, Map.of(), List.of(), exactKeyCase);
            }
        }
        List<String> defIds = definitionIds;
        return switch (StatusJoin.planFor(wanted)) {
            case INVERTED ->
                invertedPlan(engine, req, wanted, pageSize, bff, defIds, exactKeyCase, exhaustCap, priority);
            case MIXED ->
                mixedPlan(engine, req, wanted, pageSize, bff, defIds, exactKeyCase, exhaustCap, window, priority);
        };
    }

    /**
     * Which business-key substring filter this engine honours (#997): false = the ignore-case one
     * (7.1, 8.0), true = only the exact-case one (6.8). An engine that drops both (6.3) is
     * refused: trusting the result would return confidently unfiltered rows (ARCH §2.5 family).
     */
    private boolean keyCaseCounts(EngineConfig engine) {
        if (!filterIgnored(engine, ProcessInstanceQuery.builder().processBusinessKeyLikeIgnoreCase(KEY_CANARY))) {
            return false;
        }
        if (filterIgnored(engine, ProcessInstanceQuery.builder().processBusinessKeyLike(KEY_CANARY))) {
            throw new IllegalStateException(
                    "businessKeyLike is not supported by this engine version (the filter is silently ignored)"
                            + " — use exact businessKey");
        }
        return true;
    }

    /**
     * Call-time detection of the ignored-field cliff, same doctrine as the runtime
     * {@code processInstanceIds} fallback: an impossible-match canary that still returns
     * rows proves the engine dropped the filter. One size=1 query, only when the search
     * actually uses businessKeyLike. (An empty engine passes trivially — and trivially
     * returns no wrong rows either.)
     */
    private boolean filterIgnored(EngineConfig engine, ProcessInstanceQuery.Builder canary) {
        return flowable.queryHistoricProcessInstances(
                                engine,
                                CallPriority.INTERACTIVE,
                                canary.size(1).tenantId(engine.tenantId()).build())
                        .total()
                > 0;
    }

    /* ================= INVERTED plan — drive FROM the job queues ================= */

    private EngineSlice invertedPlan(
            EngineConfig engine,
            SearchRequest req,
            Set<InstanceStatus> wanted,
            int pageSize,
            BffFilters bff,
            List<String> definitionIds,
            boolean exactKeyCase,
            Integer exhaustCap,
            CallPriority priority) {
        LaneScan dlq = wanted.contains(InstanceStatus.FAILED)
                ? scanLane(engine, JobLaneKind.DEADLETTER, Map.of(), definitionIds, bff, priority)
                : LaneScan.empty();
        LaneScan failing = wanted.contains(InstanceStatus.RETRYING)
                ? scanExceptionLanes(engine, definitionIds, bff, priority)
                : LaneScan.empty();

        // BFF-side failure filters bite HERE — on the job rows, before grouping and before
        // root resolution, so a filtered-out child failure never rolls up (SPEC §8).
        Map<String, Failure> dlqByInstance = indexByInstance(applyFailureFilters(dlq.jobs(), bff));
        Map<String, Failure> failingByInstance = indexByInstance(applyFailureFilters(failing.jobs(), bff));

        // Roll-up: resolve every dead-lettered instance to its call-activity root. Parent
        // links come from BATCHED historic queries (level by level) — never one engine call
        // per instance; the walk itself is pure and cycle-guarded (StatusJoin).
        Map<String, String> parentMap = resolveParentMap(engine, dlqByInstance.keySet());
        Set<String> rolledUpRoots = new HashSet<>();
        Map<String, Failure> rollupFailure = new HashMap<>();
        for (Map.Entry<String, Failure> child : dlqByInstance.entrySet()) {
            String root = StatusJoin.resolveRoot(child.getKey(), parentMap::get, props.hierarchyMaxDepthOrDefault());
            if (!root.equals(child.getKey())) {
                rolledUpRoots.add(root);
                rollupFailure.merge(root, child.getValue(), Failure::merge);
            }
        }

        Set<String> ids = new HashSet<>();
        ids.addAll(dlqByInstance.keySet());
        ids.addAll(rolledUpRoots);
        ids.addAll(failingByInstance.keySet());
        if (ids.isEmpty()) {
            return new EngineSlice(List.of(), 0, dlq.marker(), failing.marker(), Map.of(), List.of(), exactKeyCase);
        }

        // Hydration: the historic query carrying the id set plus the remaining filters —
        // the engine (not the BFF) evaluates businessKey/time/variable predicates. The grid
        // read takes ONE page; exhaustive resolution (v1.x #2) pages the same query until
        // the id set is fully hydrated or the harvest overflows the cap.
        List<ProcessInstanceRow> rows = new ArrayList<>();
        Map<InstanceStatus, Long> counts = new EnumMap<>(InstanceStatus.class);
        long total = 0;
        int start = 0;
        while (true) {
            ProcessInstanceQuery.Builder body = historicBody(engine, req, pageSize, definitionIds, exactKeyCase)
                    .processInstanceIds(List.copyOf(ids));
            if (start > 0) body.start(start);
            ProcessInstancePage page = flowable.queryHistoricProcessInstances(engine, priority, body.build());
            List<ProcessInstanceRecord> data = page.dataOrEmpty();
            total = page.total();

            Map<String, Boolean> suspendedById = suspendedFlags(engine, openIds(data), priority);
            Set<String> activityMatched = activityMatches(engine, openIds(data), bff, priority);

            for (ProcessInstanceRecord pi : data) {
                String id = pi.id();
                InstanceStatusFlags flags = new InstanceStatusFlags(
                        pi.endTime() != null,
                        suspendedById.getOrDefault(id, false),
                        dlqByInstance.containsKey(id),
                        failingByInstance.containsKey(id),
                        rolledUpRoots.contains(id));
                if (activityMatched != null && !activityMatched.contains(id)) continue;
                // Facets count every candidate that survived the non-status filters (SPEC §8),
                // keyed by primary chip, BEFORE the status predicate — lower bounds under caps.
                counts.merge(flags.primaryStatus(), 1L, Long::sum);
                if (!StatusJoin.matches(flags, wanted)) continue;
                Failure failure =
                        dlqByInstance.getOrDefault(id, rollupFailure.getOrDefault(id, failingByInstance.get(id)));
                rows.add(search.row(engine, pi, flags, failure));
            }
            start += data.size();
            if (exhaustCap == null || data.isEmpty() || start >= total || rows.size() > exhaustCap) break;
        }
        return new EngineSlice(rows, total, dlq.marker(), failing.marker(), counts, List.of(), exactKeyCase);
    }

    /* ================= MIXED plan — historic first, enrich the page ================= */

    private EngineSlice mixedPlan(
            EngineConfig engine,
            SearchRequest req,
            Set<InstanceStatus> wanted,
            int pageSize,
            BffFilters bff,
            List<String> definitionIds,
            boolean exactKeyCase,
            Integer exhaustCap,
            PageWindow window,
            CallPriority priority) {
        // RETRYING tier: two capped lane scans → membership set (the failing lanes are
        // small). Scanned ONCE — the exhaustive loop below must not repeat it per page.
        LaneScan failing = scanExceptionLanes(engine, definitionIds, bff, priority);
        Map<String, Failure> failingByInstance = indexByInstance(applyFailureFilters(failing.jobs(), bff));

        List<ProcessInstanceRow> rows = new ArrayList<>();
        Map<InstanceStatus, Long> counts = new EnumMap<>(InstanceStatus.class);
        // The raw sort-keys of EVERY row the engine returns (pre BFF-filter) feed the deep-paging
        // cursor's offset advance — collected for the deep-page window AND for a normal page-1 search
        // (which is a single page here, since exhaustCap is null → one loop iteration) so the ENTRY
        // cursor can resume after it. Unused (but harmless) on the exhaustive filter-bulk path.
        List<String> rawWindowStartKeys = new ArrayList<>();
        long total = 0;
        int start = window != null ? window.start() : 0;
        // Resolved once per plan run, at the first page that has open rows (#937).
        Boolean deadLetterQueueEmpty = null;
        // Null = not read. Bulk resolution (exhaustCap) shows no column, so it never reads it.
        Map<String, String> openTasks = notBlank(req.processDefinitionKey()) && exhaustCap == null ? null : Map.of();
        while (true) {
            ProcessInstanceQuery.Builder body = historicBody(engine, req, pageSize, definitionIds, exactKeyCase);
            // Narrow finished when the status OR-set is one-sided (pure optimization).
            boolean wantsOpen = wanted.stream().anyMatch(s -> s != InstanceStatus.COMPLETED);
            boolean wantsCompleted = wanted.contains(InstanceStatus.COMPLETED);
            if (wantsCompleted && !wantsOpen) body.finished(true);
            else if (wantsOpen && !wantsCompleted) body.finished(false);
            if (start > 0) body.start(start);

            ProcessInstancePage historic = flowable.queryHistoricProcessInstances(engine, priority, body.build());
            List<ProcessInstanceRecord> data = historic.dataOrEmpty();
            total = historic.total();
            if (exhaustCap != null && total > exhaustCap) {
                // Exhaustive resolution over a candidate pool this size would N+1-enrich
                // every row — refuse honestly instead of enumerating a subset (v1.x #2).
                throw new IllegalStateException("the criteria match " + total
                        + " candidate instances on this engine — over the " + exhaustCap
                        + "-item filter-bulk cap; narrow the filter");
            }
            for (ProcessInstanceRecord pi : data) rawWindowStartKeys.add(pi.startTime());
            Set<String> open = openIds(data);

            Map<String, Boolean> suspendedById = suspendedFlags(engine, open, priority);
            // DLQ membership per candidate OPEN row — the sanctioned bounded N+1 over one
            // page (ARCH §2.3), parallelized on virtual threads, throttled by the engine
            // bulkhead. One count-only query first: an engine with an empty dead-letter queue
            // (the common case) costs one call per search instead of one per open row.
            if (deadLetterQueueEmpty == null && !open.isEmpty()) {
                deadLetterQueueEmpty = deadLetterQueueEmpty(engine, priority);
            }
            Map<String, Failure> dlqByInstance = Boolean.TRUE.equals(deadLetterQueueEmpty)
                    ? Map.of()
                    : deadLetterMembership(engine, open, bff, priority);
            Set<String> activityMatched = activityMatches(engine, open, bff, priority);

            for (ProcessInstanceRecord pi : data) {
                String id = pi.id();
                InstanceStatusFlags flags = new InstanceStatusFlags(
                        pi.endTime() != null,
                        suspendedById.getOrDefault(id, false),
                        dlqByInstance.containsKey(id),
                        failingByInstance.containsKey(id),
                        false); // subprocess roll-up is a property of the INVERTED plan
                Failure failure = dlqByInstance.getOrDefault(id, failingByInstance.get(id));
                // A failure-evidence filter means only failure-bearing rows can match (SPEC §8).
                if (bff.anyFailureFilter() && failure == null) continue;
                if (activityMatched != null && !activityMatched.contains(id)) continue;
                counts.merge(flags.primaryStatus(), 1L, Long::sum);
                if (!StatusJoin.matches(flags, wanted)) continue;
                ProcessInstanceRow row = search.row(engine, pi, flags, failure);
                if (flags.primaryStatus() == InstanceStatus.ACTIVE && failure == null) {
                    if (openTasks == null) openTasks = openTasksOf(engine, req.processDefinitionKey(), priority);
                    row = row.withCurrentActivity(openTasks.get(id));
                }
                rows.add(row);
            }
            start += data.size();
            // A deep-paging window is exactly ONE page (exhaustCap is null there → the same break).
            if (exhaustCap == null || data.isEmpty() || start >= total || rows.size() > exhaustCap) break;
        }
        return new EngineSlice(rows, total, null, failing.marker(), counts, rawWindowStartKeys, exactKeyCase);
    }

    /**
     * The current-activity leg (SPEC §8: "activity id/name contains"): unfinished historic
     * activities per candidate OPEN row — a bounded N+1 like the DLQ membership check, on
     * virtual threads behind the engine bulkhead. Null = filter absent (no restriction);
     * completed rows can never match (they have no unfinished activities).
     */
    private Set<String> activityMatches(
            EngineConfig engine, Set<String> openIds, BffFilters bff, CallPriority priority) {
        if (bff.currentActivity() == null) return null;
        if (openIds.isEmpty()) return Set.of();
        String needle = bff.currentActivity().toLowerCase(Locale.ROOT);
        Map<String, Boolean> hits = parallelPerId(openIds, id -> {
            for (ActivityInstanceRecord activity : flowable.listUnfinishedActivities(
                            engine, priority, id, engine.tenantId(), engine.maxPageSizeOrDefault())
                    .dataOrEmpty()) {
                if (containsIgnoreCase(activity.activityId(), needle)
                        || containsIgnoreCase(activity.activityName(), needle)) {
                    return true;
                }
            }
            return false;
        });
        Set<String> matched = new HashSet<>();
        hits.forEach((id, hit) -> {
            if (Boolean.TRUE.equals(hit)) matched.add(id);
        });
        return matched;
    }

    /**
     * What each instance of one definition waits on: "task name (assignee)" per instance id, from
     * ONE bounded task query (#891; user tasks only, no batched lookup by instance id exists before
     * 8.0). Sorted by instance id, so a page cut by the cap can hold an incomplete task list for its
     * LAST instance only: that one is dropped, and instances past the cap stay empty. The column is
     * extra information: a failed read leaves it empty and never fails the search.
     */
    private Map<String, String> openTasksOf(EngineConfig engine, String definitionKey, CallPriority priority) {
        Map<String, String> query = new HashMap<>(
                Map.of("processDefinitionKey", definitionKey, "sort", "processInstanceId", "order", "asc"));
        tenant(engine).ifPresent(t -> query.put("tenantId", t));
        List<TaskRecord> tasks;
        boolean truncated;
        try {
            TaskPage page = flowable.listRuntimeTasks(engine, priority, query, engine.maxPageSizeOrDefault());
            tasks = page.dataOrEmpty();
            truncated = page.total() > tasks.size();
        } catch (RuntimeException e) {
            log.warn("Engine {} task query for the activity column failed: {}", engine.id(), e.toString());
            return Map.of();
        }
        Map<String, Set<String>> labels = new LinkedHashMap<>();
        for (TaskRecord task : tasks) {
            if (task.processInstanceId() == null) continue; // a CMMN or standalone task
            String name = notBlank(task.name()) ? task.name() : task.taskDefinitionKey();
            labels.computeIfAbsent(task.processInstanceId(), id -> new LinkedHashSet<>())
                    .add(notBlank(task.assignee()) ? name + " (" + task.assignee() + ")" : name);
        }
        if (truncated && !tasks.isEmpty()) labels.remove(tasks.getLast().processInstanceId());
        Map<String, String> byInstance = new HashMap<>();
        labels.forEach((id, names) -> byInstance.put(id, String.join(", ", names)));
        return byInstance;
    }

    private static boolean containsIgnoreCase(String haystack, String lowerCaseNeedle) {
        return haystack != null && haystack.toLowerCase(Locale.ROOT).contains(lowerCaseNeedle);
    }

    /** M2b BFF-side failure filters over one scan leg's job rows (pure predicate in StatusJoin). */
    private static List<JobRecord> applyFailureFilters(List<JobRecord> jobs, BffFilters bff) {
        if (!bff.anyFailureFilter()) return jobs;
        return jobs.stream()
                .filter(job -> StatusJoin.jobMatchesFailureFilters(
                        job, bff.failedAfter(), bff.failedBefore(), bff.errorText()))
                .toList();
    }

    /* ================= scan legs ================= */

    private record LaneScan(List<JobRecord> jobs, boolean truncated, int scanned) {
        static LaneScan empty() {
            return new LaneScan(List.of(), false, 0);
        }

        LaneScan and(LaneScan other) {
            List<JobRecord> all = new ArrayList<>(jobs);
            all.addAll(other.jobs());
            return new LaneScan(all, truncated || other.truncated(), scanned + other.scanned());
        }

        /** ARCH §2.3 honesty marker: {@code "truncated@N"}, null when the scan completed. */
        String marker() {
            return truncated ? "truncated@" + scanned : null;
        }
    }

    /** RETRYING tier = BOTH withException lanes: a failing async job parks in the TIMER table between attempts. */
    private LaneScan scanExceptionLanes(
            EngineConfig engine, List<String> definitionIds, BffFilters bff, CallPriority priority) {
        Map<String, String> withException = Map.of("withException", "true");
        return scanLane(engine, JobLaneKind.EXECUTABLE, withException, definitionIds, bff, priority)
                .and(scanLane(engine, JobLaneKind.TIMER, withException, definitionIds, bff, priority));
    }

    /**
     * Bounded exhaustive paging of one job lane — NEVER a single unpaged fetch (default page
     * size is 10; anything past it would silently declassify FAILED → ACTIVE). A definition
     * filter arrives pre-resolved as concrete per-version {@code processDefinitionId}s (null =
     * unfiltered). The signature drill-down bites here, where the lane is known — the
     * refinement bridge needs it for the representative stacktrace fetch.
     */
    private LaneScan scanLane(
            EngineConfig engine,
            JobLaneKind lane,
            Map<String, String> baseFilters,
            List<String> resolvedDefinitionIds,
            BffFilters bff,
            CallPriority priority) {
        int cap = engine.dlqScanCapOrDefault();
        int pageSize = engine.maxPageSizeOrDefault();
        List<String> definitionIds =
                resolvedDefinitionIds == null ? java.util.Collections.singletonList(null) : resolvedDefinitionIds;

        List<JobRecord> jobs = new ArrayList<>();
        int scanned = 0;
        boolean truncated = false;
        for (String definitionId : definitionIds) {
            Map<String, String> filters = new HashMap<>(baseFilters);
            if (definitionId != null) filters.put("processDefinitionId", definitionId);
            tenant(engine).ifPresent(t -> filters.put("tenantId", t));

            int start = 0;
            while (true) {
                int size = Math.min(pageSize, cap - scanned);
                if (size <= 0) {
                    truncated = true;
                    break;
                }
                JobPage page = flowable.listJobs(engine, priority, lane, filters, start, size);
                List<JobRecord> batch = page.dataOrEmpty();
                scanned += batch.size();
                jobs.addAll(batch);
                start += batch.size();
                if (batch.isEmpty() || start >= page.total()) break; // lane exhausted
            }
            if (truncated) break;
        }
        return new LaneScan(applySignatureFilter(jobs, bff), truncated, scanned);
    }

    /**
     * The signature drill-down over one lane's job rows (SPEC §8, R-SEM-03), delegating to the
     * pure matcher ({@link StatusJoin#filterBySignatureHash}).
     *
     * <p>Algo v2 (#270) made group identity snippet-only, so this no longer injects a
     * representative-stacktrace fetch or spends the sample cap: the job rows already carry
     * everything the hash is computed from. One fewer engine call per drilled lane, and the
     * drill can no longer come back empty for a card that is currently failing.
     */
    private static List<JobRecord> applySignatureFilter(List<JobRecord> jobs, BffFilters bff) {
        if (bff.signatureHash() == null || jobs.isEmpty()) return jobs;
        return StatusJoin.filterBySignatureHash(jobs, bff.signatureHash());
    }

    /** CMMN-filtered fold of job rows into per-instance failure evidence. */
    private static Map<String, Failure> indexByInstance(List<JobRecord> jobs) {
        Map<String, Failure> index = new HashMap<>();
        for (JobRecord job : jobs) {
            if (!StatusJoin.isBpmnJob(job)) continue; // shared job tables — drop CMMN scopes
            index.merge(job.processInstanceId(), new Failure(job.createTime(), job.exceptionMessage()), Failure::merge);
        }
        return index;
    }

    /* ================= enrichment legs ================= */

    /**
     * Suspended state for the displayed open rows: ONE bulk runtime query — with a fallback
     * to per-id GETs when the engine silently ignores {@code processInstanceIds} (proven on
     * 6.3.1: unknown query fields are dropped and the result is UNFILTERED; trusting it
     * would join foreign rows). Detection: any returned id outside the requested set, or an
     * impossible total.
     */
    private Map<String, Boolean> suspendedFlags(EngineConfig engine, Set<String> ids, CallPriority priority) {
        if (ids.isEmpty()) return Map.of();
        ProcessInstanceQuery body = ProcessInstanceQuery.builder()
                .processInstanceIds(List.copyOf(ids))
                .size(ids.size())
                .tenantId(engine.tenantId())
                .build();
        ProcessInstancePage page = flowable.queryRuntimeProcessInstances(engine, priority, body);

        Map<String, Boolean> byId = new HashMap<>();
        boolean filterIgnored = page.total() > ids.size();
        for (ProcessInstanceRecord pi : page.dataOrEmpty()) {
            String id = pi.id();
            if (!ids.contains(id)) {
                filterIgnored = true;
                break;
            }
            byId.put(id, Boolean.TRUE.equals(pi.suspended()));
        }
        if (!filterIgnored) return byId;

        log.debug("Engine {} ignored processInstanceIds on the runtime query — per-id fallback", engine.id());
        return parallelPerId(ids, id -> {
            ProcessInstanceRecord pi = flowable.getRuntimeProcessInstance(engine, priority, id);
            return pi != null && Boolean.TRUE.equals(pi.suspended());
        });
    }

    /**
     * Count-only pre-check for the grid plan: does this engine's dead-letter queue hold anything
     * at all (within the engine's tenant)? Asked of the engine at search time, not read from the
     * health snapshot: a snapshot is minutes old, and a job dead-lettered since then would show
     * its instance as ACTIVE. CMMN-scoped jobs count too; they can only disable the skip.
     */
    private boolean deadLetterQueueEmpty(EngineConfig engine, CallPriority priority) {
        Map<String, String> filters = new HashMap<>();
        tenant(engine).ifPresent(t -> filters.put("tenantId", t));
        return flowable.listJobs(engine, priority, JobLaneKind.DEADLETTER, filters, 0, 1)
                        .total()
                == 0;
    }

    /** Bounded N+1 DLQ membership for one page of open rows, parallel on virtual threads. */
    private Map<String, Failure> deadLetterMembership(
            EngineConfig engine, Set<String> ids, BffFilters bff, CallPriority priority) {
        if (ids.isEmpty()) return Map.of();
        Map<String, Failure> result = new ConcurrentHashMap<>();
        parallelPerId(ids, id -> {
            Map<String, String> filters = new HashMap<>();
            filters.put("processInstanceId", id);
            tenant(engine).ifPresent(t -> filters.put("tenantId", t));
            JobPage page = flowable.listJobs(
                    engine, priority, JobLaneKind.DEADLETTER, filters, 0, engine.maxPageSizeOrDefault());
            // Same failure-window/error-text/signature semantics as the inverted plan's scan legs.
            Map<String, Failure> perInstance =
                    indexByInstance(applyFailureFilters(applySignatureFilter(page.dataOrEmpty(), bff), bff));
            Failure failure = perInstance.get(id);
            if (failure != null) result.put(id, failure);
            return true;
        });
        return result;
    }

    /**
     * Parent links for the roll-up, resolved level by level with BATCHED historic queries
     * (chunked to the engine page cap). Depth is bounded here AND in the walk itself.
     */
    private Map<String, String> resolveParentMap(EngineConfig engine, Set<String> instanceIds) {
        Map<String, String> parentMap = new HashMap<>();
        Set<String> frontier = new HashSet<>(instanceIds);
        for (int depth = 0; depth < props.hierarchyMaxDepthOrDefault() && !frontier.isEmpty(); depth++) {
            Map<String, ProcessInstanceRecord> rows = fetchHistoricByIds(engine, frontier);
            Set<String> next = new HashSet<>();
            for (String id : frontier) {
                ProcessInstanceRecord row = rows.get(id);
                String parent = row != null ? row.superProcessInstanceId() : null;
                parentMap.put(id, parent);
                if (parent != null && !parentMap.containsKey(parent)) next.add(parent);
            }
            frontier = next;
        }
        return parentMap;
    }

    /** Historic rows by id, chunked to the engine's page cap, chunks fetched in parallel. */
    private Map<String, ProcessInstanceRecord> fetchHistoricByIds(EngineConfig engine, Collection<String> ids) {
        List<String> all = List.copyOf(ids);
        int chunkSize = engine.maxPageSizeOrDefault();
        List<List<String>> chunks = new ArrayList<>();
        for (int i = 0; i < all.size(); i += chunkSize) {
            chunks.add(all.subList(i, Math.min(i + chunkSize, all.size())));
        }
        Map<String, ProcessInstanceRecord> byId = new ConcurrentHashMap<>();
        List<CompletableFuture<Void>> futures = new ArrayList<>();
        for (List<String> chunk : chunks) {
            futures.add(CompletableFuture.runAsync(
                    () -> {
                        ProcessInstanceQuery body = ProcessInstanceQuery.builder()
                                .processInstanceIds(chunk)
                                .size(chunk.size())
                                .tenantId(engine.tenantId())
                                .build();
                        for (ProcessInstanceRecord row : flowable.queryHistoricProcessInstances(
                                        engine, CallPriority.INTERACTIVE, body)
                                .dataOrEmpty()) {
                            byId.put(row.id(), row);
                        }
                    },
                    fanout));
        }
        CompletableFuture.allOf(futures.toArray(CompletableFuture[]::new)).join();
        return byId;
    }

    private <T> Map<String, T> parallelPerId(Set<String> ids, java.util.function.Function<String, T> lookup) {
        Map<String, T> out = new ConcurrentHashMap<>();
        List<CompletableFuture<Void>> futures = new ArrayList<>();
        for (String id : ids) {
            futures.add(CompletableFuture.runAsync(() -> out.put(id, lookup.apply(id)), fanout));
        }
        CompletableFuture.allOf(futures.toArray(CompletableFuture[]::new)).join();
        return out;
    }

    /**
     * Shared scalar/variable filters (AND semantics, SPEC §3.A). No engine serializes
     * processDefinitionKey/version on historic rows across the version matrix — both are
     * derived from processDefinitionId ({@code key:version:uuid}).
     */
    private ProcessInstanceQuery.Builder historicBody(
            EngineConfig engine, SearchRequest req, int pageSize, List<String> definitionIds, boolean exactKeyCase) {
        ProcessInstanceQuery.Builder body = ProcessInstanceQuery.builder();
        if (req.definitionVersion() != null && definitionIds != null && !definitionIds.isEmpty()) {
            // key+version resolve to exactly one deployed definition per engine — push the
            // concrete id down (processDefinitionVersion is not queryable across the matrix).
            body.processDefinitionId(definitionIds.get(0));
        } else if (notBlank(req.processDefinitionKey())) {
            body.processDefinitionKey(req.processDefinitionKey());
        }
        if (notBlank(req.businessKey())) body.processBusinessKey(req.businessKey());
        // Substring semantics: wrap unless the caller already sent a % pattern. Engines that
        // silently drop this field were rejected earlier (keyCaseCounts canaries).
        if (notBlank(req.businessKeyLike())) {
            String pattern = likePattern(req.businessKeyLike());
            if (exactKeyCase) body.processBusinessKeyLike(pattern);
            else body.processBusinessKeyLikeIgnoreCase(pattern);
        }
        if (notBlank(req.startedAfter())) body.startedAfter(req.startedAfter());
        if (notBlank(req.startedBefore())) body.startedBefore(req.startedBefore());
        body.tenantId(engine.tenantId());
        if (req.variables() != null && !req.variables().isEmpty()) {
            body.variables(req.variables().stream()
                    .map(v -> new ProcessInstanceQuery.VariableFilter(
                            v.name(), v.value(), v.operation() != null ? v.operation() : "equals", v.type()))
                    .toList());
        }
        return body.size(pageSize).sort("startTime", "desc");
    }

    /**
     * Concrete deployed definition ids for a key, optionally narrowed to ONE exact version.
     * Paged to exhaustion: a long-deployed key accumulates more versions than one engine
     * page holds, and a version outside the first page must not silently vanish from the
     * scan-leg pushdown (it would return an honestly-WRONG empty slice).
     */
    private List<String> resolveDefinitionIds(EngineConfig engine, String key, Integer version, CallPriority priority) {
        List<String> ids = new ArrayList<>();
        int pageSize = engine.maxPageSizeOrDefault();
        int start = 0;
        while (true) {
            ProcessDefinitionPage page =
                    flowable.listProcessDefinitionsByKey(engine, priority, key, version, start, pageSize);
            List<ProcessDefinitionRecord> data = page.dataOrEmpty();
            for (ProcessDefinitionRecord def : data) {
                String id = def.id();
                if (id != null) ids.add(id);
            }
            start += data.size();
            if (data.isEmpty() || start >= page.total()) {
                return ids;
            }
        }
    }

    private static Set<String> openIds(List<ProcessInstanceRecord> historicRows) {
        Set<String> open = new HashSet<>();
        for (ProcessInstanceRecord pi : historicRows) {
            if (pi.endTime() == null) open.add(pi.id());
        }
        return open;
    }

    private static java.util.Optional<String> tenant(EngineConfig engine) {
        return notBlank(engine.tenantId()) ? java.util.Optional.of(engine.tenantId()) : java.util.Optional.empty();
    }
}
