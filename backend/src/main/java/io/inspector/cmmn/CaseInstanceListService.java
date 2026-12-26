package io.inspector.cmmn;

import io.inspector.action.GuardRefusedException;
import io.inspector.aggregate.PagingCursor;
import io.inspector.api.MdcPropagatingExecutors;
import io.inspector.client.CaseDefinitionRecord;
import io.inspector.client.CaseInstancePage;
import io.inspector.client.CaseInstanceRecord;
import io.inspector.client.CmmnApiClient;
import io.inspector.client.GuardedCaller.CallPriority;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.dto.CaseInstanceList;
import io.inspector.dto.CaseInstanceList.CaseEngineOutcome;
import io.inspector.dto.CaseInstanceList.CaseInstanceEngine;
import io.inspector.dto.CaseInstanceList.CaseInstanceRow;
import io.inspector.registry.EngineRegistry;
import jakarta.annotation.PreDestroy;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.web.client.HttpClientErrorException;

/**
 * Lists CMMN case instances across engines, newest start first (#991).
 *
 * <p>One bounded window per engine, read in parallel, merged like the jobs explorer: only the heads
 * of the engine windows are taken, so each engine's part is a prefix of its list and the opaque
 * cursor holds one exact position per engine.
 *
 * <p>Measured on 6.8, 7.1 and 8.0: {@code caseDefinitionKey}, {@code caseDefinitionId}, {@code
 * businessKey}, {@code tenantId}, {@code finished} and {@code sort=startTime} are honoured on both
 * routes; an unknown parameter is dropped in silence. So the rows are checked against the filters: an
 * engine whose rows contradict one ignored it, its rows are left out and it is named. A case row
 * carries no definition key, so the key is read from the row's definition.
 */
@Service
public class CaseInstanceListService {

    private static final Logger log = LoggerFactory.getLogger(CaseInstanceListService.class);

    private static final long CURSOR_TTL_MILLIS = Duration.ofMinutes(10).toMillis();
    private static final String SORT = "startTime";

    /** R-NFR-01: registered engines. Nothing enforces it, so a larger registry raises the bound. */
    private static final int MAX_REGISTERED_ENGINES = 20;

    private final EngineRegistry registry;
    private final CmmnApiClient flowable;
    private final ExecutorService fanout = MdcPropagatingExecutors.newVirtualThreadPerTaskExecutor();

    public CaseInstanceListService(EngineRegistry registry, CmmnApiClient flowable) {
        this.registry = registry;
        this.flowable = flowable;
    }

    /** What to list. A null text filter is not applied; {@code engineId} null means every engine. */
    public record Query(
            boolean ended,
            String caseDefinitionKey,
            String caseDefinitionId,
            String businessKey,
            String engineId,
            int size) {

        /** What makes it the same list for a cursor; the page size may change. */
        private String listKey() {
            return Arrays.asList(ended, caseDefinitionKey, caseDefinitionId, businessKey, engineId)
                    .toString();
        }
    }

    /** {@code readableEngineIds}: the read-scope set, resolved on the request thread; null = every engine. */
    public CaseInstanceList list(Query query, String cursor, Set<String> readableEngineIds) {
        long now = System.currentTimeMillis();
        Map<String, Integer> offsets = offsetsOf(cursor, query.listKey(), now);

        Map<EngineConfig, CompletableFuture<Window>> reads = new LinkedHashMap<>();
        for (EngineConfig engine : registry.all()) {
            if (readableEngineIds != null && !readableEngineIds.contains(engine.id())) {
                continue;
            }
            if (query.engineId() != null && !query.engineId().equals(engine.id())) {
                continue; // after the read-scope check: an unreadable named engine stays silently narrowed
            }
            int offset = offsets.getOrDefault(engine.id(), 0);
            reads.put(engine, CompletableFuture.supplyAsync(() -> read(engine, query, offset), fanout));
        }
        List<Window> windows = new ArrayList<>();
        reads.forEach((engine, read) -> windows.add(await(engine, read, offsets.getOrDefault(engine.id(), 0))));

        List<CaseInstanceRow> rows = merge(windows, query);
        Map<String, Integer> nextOffsets = new HashMap<>();
        boolean more = false;
        for (Window window : windows) {
            if (window.outcome == CaseEngineOutcome.READ || window.outcome == CaseEngineOutcome.FAILED) {
                nextOffsets.put(window.engineId, window.position()); // a failed engine is asked again from here
            }
            more |= window.hasHead() || window.moreBehind;
        }
        String nextCursor = more
                ? new PagingCursor(
                                PagingCursor.VERSION, now, query.listKey(), SORT, "desc", nextOffsets, null, List.of())
                        .encode()
                : null;
        return new CaseInstanceList(rows, windows.stream().map(Window::answer).toList(), nextCursor);
    }

    /** One engine's window. A refusal of the engine is an outcome; only an engine error throws. */
    private Window read(EngineConfig engine, Query query, int offset) {
        try {
            CmmnCapabilities.requireScopeType(registry, engine);
        } catch (GuardRefusedException refused) {
            return "capability-unavailable".equals(refused.code())
                    ? Window.without(engine, offset, CaseEngineOutcome.NO_CMMN, null)
                    : Window.without(engine, offset, CaseEngineOutcome.FAILED, refused.getMessage());
        }
        int depthLeft = engine.deepPagingMaxDepthOrDefault() - offset;
        boolean walled = depthLeft <= 0;
        // Walled: still ask for one case, for the total only.
        int asked = Math.max(1, Math.min(Math.min(query.size(), engine.maxPageSizeOrDefault()), depthLeft));
        Map<String, String> filters = filtersOf(engine, query);
        CaseInstancePage page;
        try {
            page = flowable.listCaseInstances(engine, CallPriority.INTERACTIVE, query.ended(), filters, offset, asked);
        } catch (HttpClientErrorException.NotFound e) {
            return Window.without(engine, offset, CaseEngineOutcome.NO_CMMN, null); // no such route
        }
        List<CaseInstanceRecord> data = page == null ? List.of() : page.dataOrEmpty();
        Map<String, CaseDefinitionRecord> definitions = definitionsOf(engine, data, query.caseDefinitionKey() != null);
        if (data.stream().anyMatch(row -> contradicts(row, query, filters, definitions))) {
            return Window.without(engine, offset, CaseEngineOutcome.FILTER_IGNORED, null);
        }
        long total = page == null ? 0 : page.total();
        boolean moreBehind = !walled && data.size() >= asked && offset + data.size() < total && depthLeft > asked;
        return new Window(
                engine.id(),
                CaseEngineOutcome.READ,
                null,
                walled ? List.of() : data,
                definitions,
                offset,
                total,
                moreBehind);
    }

    private static Map<String, String> filtersOf(EngineConfig engine, Query query) {
        Map<String, String> filters = new LinkedHashMap<>();
        putIfSet(filters, "caseDefinitionKey", query.caseDefinitionKey());
        putIfSet(filters, "caseDefinitionId", query.caseDefinitionId());
        putIfSet(filters, "businessKey", query.businessKey());
        putIfSet(filters, "tenantId", engine.tenantId());
        return filters;
    }

    private static void putIfSet(Map<String, String> filters, String name, String value) {
        if (value != null && !value.isBlank()) {
            filters.put(name, value);
        }
    }

    /**
     * The definitions of the rows, each distinct id read once. {@code needed}: the key filter is
     * checked against them, so a failed read fails the engine; otherwise the row goes without a key.
     */
    private Map<String, CaseDefinitionRecord> definitionsOf(
            EngineConfig engine, List<CaseInstanceRecord> rows, boolean needed) {
        Map<String, CaseDefinitionRecord> definitions = new HashMap<>();
        for (CaseInstanceRecord row : rows) {
            String id = row.caseDefinitionId();
            if (id == null || definitions.containsKey(id)) {
                continue;
            }
            try {
                definitions.put(id, flowable.getCmmnCaseDefinition(engine, CallPriority.INTERACTIVE, id));
            } catch (RuntimeException e) {
                if (needed) {
                    throw e;
                }
                definitions.put(id, null);
            }
        }
        return definitions;
    }

    /** True when the engine cannot have applied a filter to this row. */
    private static boolean contradicts(
            CaseInstanceRecord row,
            Query query,
            Map<String, String> filters,
            Map<String, CaseDefinitionRecord> definitions) {
        CaseDefinitionRecord definition = definitions.get(row.caseDefinitionId());
        return differs(query.caseDefinitionKey(), definition == null ? null : definition.key())
                || differs(query.caseDefinitionId(), row.caseDefinitionId())
                || differs(query.businessKey(), row.businessKey())
                || differs(filters.get("tenantId"), row.tenantId())
                || (query.ended() && row.endTime() == null);
    }

    private static boolean differs(String wanted, String actual) {
        return wanted != null && !wanted.equals(actual);
    }

    private static Window await(EngineConfig engine, CompletableFuture<Window> read, int offset) {
        long budgetMs = engine.timeoutsOrDefault().read() * 4L + 2000;
        try {
            return read.get(budgetMs, TimeUnit.MILLISECONDS);
        } catch (TimeoutException e) {
            read.cancel(true);
            return Window.without(engine, offset, CaseEngineOutcome.FAILED, "timeout after " + budgetMs + "ms");
        } catch (ExecutionException e) {
            log.warn("Engine {} case list failed: {}", engine.id(), e.getCause().toString());
            return Window.without(
                    engine, offset, CaseEngineOutcome.FAILED, e.getCause().getMessage());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return Window.without(engine, offset, CaseEngineOutcome.FAILED, "interrupted");
        }
    }

    /**
     * Takes the newest head of the engine windows until the page is full. Stops when a window with
     * more behind it runs empty, because its next case is not known. A case without a start time
     * counts as newest, so it never holds back the dated ones behind it.
     */
    private static List<CaseInstanceRow> merge(List<Window> windows, Query query) {
        List<CaseInstanceRow> rows = new ArrayList<>();
        while (rows.size() < query.size()
                && windows.stream().noneMatch(window -> window.moreBehind && !window.hasHead())) {
            Window newest = windows.stream()
                    .filter(Window::hasHead)
                    .min(Comparator.comparing(Window::headStart, Comparator.nullsFirst(Comparator.reverseOrder())))
                    .orElse(null);
            if (newest == null) {
                break;
            }
            rows.add(newest.take(query.ended()));
        }
        return rows;
    }

    /** The per-engine positions of a cursor, or none. 400 on a cursor of another list, before any read. */
    private Map<String, Integer> offsetsOf(String cursor, String listKey, long now) {
        if (cursor == null || cursor.isBlank()) {
            return Map.of();
        }
        Map<String, Integer> depthCaps = new HashMap<>();
        registry.all().forEach(engine -> depthCaps.put(engine.id(), engine.deepPagingMaxDepthOrDefault()));
        PagingCursor decoded = PagingCursor.decode(cursor);
        int maxEngines = Math.max(MAX_REGISTERED_ENGINES, depthCaps.size());
        decoded.validateInbound(listKey, SORT, depthCaps, CURSOR_TTL_MILLIS, now, maxEngines);
        return decoded.offsets();
    }

    @PreDestroy
    void shutdown() {
        fanout.shutdownNow();
    }

    /** One engine's cases from its position, and how many of them the page took. */
    private static final class Window {
        private final String engineId;
        private final CaseEngineOutcome outcome;
        private final String error;
        private final List<CaseInstanceRecord> cases;
        private final Map<String, CaseDefinitionRecord> definitions;
        private final int offset;
        private final long total;
        private final boolean moreBehind;
        private int taken;

        Window(
                String engineId,
                CaseEngineOutcome outcome,
                String error,
                List<CaseInstanceRecord> cases,
                Map<String, CaseDefinitionRecord> definitions,
                int offset,
                long total,
                boolean moreBehind) {
            this.engineId = engineId;
            this.outcome = outcome;
            this.error = error;
            this.cases = cases;
            this.definitions = definitions;
            this.offset = offset;
            this.total = total;
            this.moreBehind = moreBehind;
        }

        static Window without(EngineConfig engine, int offset, CaseEngineOutcome outcome, String error) {
            return new Window(engine.id(), outcome, error, List.of(), Map.of(), offset, 0, false);
        }

        boolean hasHead() {
            return taken < cases.size();
        }

        Instant headStart() {
            try {
                return Instant.parse(cases.get(taken).startTime());
            } catch (RuntimeException e) {
                return null;
            }
        }

        CaseInstanceRow take(boolean ended) {
            CaseInstanceRecord row = cases.get(taken++);
            CaseDefinitionRecord definition = definitions.get(row.caseDefinitionId());
            return new CaseInstanceRow(
                    engineId,
                    row.id(),
                    row.businessKey(),
                    CaseDetailService.normalizeState(ended ? null : row, ended ? row : null, ended),
                    row.startTime(),
                    row.endTime(),
                    row.caseDefinitionId(),
                    definition == null ? null : definition.key(),
                    definition == null ? null : definition.version());
        }

        int position() {
            return offset + taken;
        }

        CaseInstanceEngine answer() {
            return new CaseInstanceEngine(
                    engineId, outcome, outcome == CaseEngineOutcome.READ ? position() : 0, total, error);
        }
    }
}
