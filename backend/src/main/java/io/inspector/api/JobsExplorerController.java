package io.inspector.api;

import io.inspector.aggregate.PagingCursor;
import io.inspector.client.GuardedCaller.CallPriority;
import io.inspector.client.JobPage;
import io.inspector.client.JobRecord;
import io.inspector.client.ProcessApiClient;
import io.inspector.client.ProcessApiClient.JobLaneKind;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.registry.EngineRegistry;
import io.inspector.security.ReadScopeGate;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * Cross-engine job browse (#515). The age filter is local: the job resources take no created range.
 *
 * <p>Paging (#980): each engine sorts its lane by due date, the page merges the engine windows and
 * the opaque cursor holds one position per engine, so the next page goes on behind the last job
 * taken from each. {@code cappedEngines} names every engine with jobs not read yet, or unread.
 *
 * <p>Optional narrowing (#901): one engine, a due window and a definition id, the last two pushed down to the engine. #979 adds
 * {@code withException} and {@code elementId}, pushed down too.
 *
 * <p>An engine can ignore a filter without an error: 6.3.1 drops {@code elementId}, and the history
 * lane drops element, definition and due window on every version. The rows tell: one that
 * contradicts the filter proves it was ignored. Such an engine's rows are left out and it is named
 * in {@code filterIgnoredEngines}, never a truncated page filtered here.
 *
 * <p>#747 (R-SAFE-17): under read-scope enforcement the fan-out covers only the engines the caller
 * may read — narrowed silently, like an implicit all-engines search. Off: every enabled engine.
 */
@RestController
@RequestMapping("/api/jobs")
public class JobsExplorerController {

    private static final long CURSOR_TTL_MILLIS = Duration.ofMinutes(10).toMillis();

    /** R-NFR-01: registered engines. Nothing enforces it, so a larger registry raises the bound. */
    private static final int MAX_REGISTERED_ENGINES = 20;

    private final EngineRegistry registry;
    private final ProcessApiClient flowable;
    private final ReadScopeGate readScope;

    public JobsExplorerController(EngineRegistry registry, ProcessApiClient flowable, ReadScopeGate readScope) {
        this.registry = registry;
        this.flowable = flowable;
        this.readScope = readScope;
    }

    @GetMapping
    @PreAuthorize("@rbac.atLeast(authentication, 'VIEWER')") // #758: a role on some engine, enforcement on or off
    public JobsPage list(
            @RequestParam(defaultValue = "executable") String lane,
            @RequestParam(required = false) Integer olderThanMinutes,
            @RequestParam(defaultValue = "20") int size,
            @RequestParam(required = false) String engineId,
            @RequestParam(required = false) Integer dueWithinMinutes,
            @RequestParam(required = false) String definitionId,
            @RequestParam(defaultValue = "false") boolean withException,
            @RequestParam(required = false) String elementId,
            @RequestParam(required = false) String cursor,
            Authentication auth) {
        Set<String> readable = readScope.readableEngineIds(auth); // null = enforcement off
        JobLaneKind kind = laneOf(lane);
        int pageSize = Math.min(Math.max(size, 1), 50);
        Instant cutoff = olderThanMinutes == null ? null : Instant.now().minus(olderThanMinutes, ChronoUnit.MINUTES);
        Map<String, String> filters = new LinkedHashMap<>();
        if (dueWithinMinutes != null) {
            // Whole seconds only: flowable-rest answers 400 on a fraction.
            filters.put(
                    "dueBefore",
                    Instant.now()
                            .plus(dueWithinMinutes, ChronoUnit.MINUTES)
                            .truncatedTo(ChronoUnit.SECONDS)
                            .toString());
        }
        if (definitionId != null && !definitionId.isBlank()) {
            filters.put("processDefinitionId", definitionId);
        }
        if (withException) {
            filters.put("withException", "true");
        }
        if (elementId != null && !elementId.isBlank()) {
            filters.put("elementId", elementId.trim());
        }
        // The history lane has no due date and answers 400 on that sort.
        String sortBy = kind == JobLaneKind.HISTORY ? "id" : "dueDate";
        Map<String, String> query = new LinkedHashMap<>(filters);
        query.put("sort", sortBy);
        query.put("order", "asc");
        // What makes it the same list. dueWithinMinutes, not the dueBefore instant, which moves on.
        String listKey = String.valueOf(Arrays.asList(
                kind,
                engineId,
                olderThanMinutes,
                dueWithinMinutes,
                filters.get("processDefinitionId"),
                withException,
                filters.get("elementId")));
        long now = System.currentTimeMillis();
        Map<String, Integer> offsets = offsetsOf(cursor, listKey, sortBy, now);

        List<Window> windows = new ArrayList<>();
        List<String> capped = new ArrayList<>();
        List<String> filterIgnored = new ArrayList<>();
        Map<String, Integer> nextOffsets = new HashMap<>();
        for (EngineConfig engine : registry.all()) {
            if (readable != null && !readable.contains(engine.id())) {
                continue;
            }
            if (engineId != null && !engineId.isBlank() && !engineId.equals(engine.id())) {
                continue; // after the read-scope check: an unreadable named engine stays silently narrowed
            }
            int offset = offsets.getOrDefault(engine.id(), 0);
            int depthLeft = engine.deepPagingMaxDepthOrDefault() - offset;
            boolean walled = offset > 0 && depthLeft <= 0;
            // Walled: still ask for one job, for the total only.
            int asked = Math.max(1, Math.min(pageSize, depthLeft));
            try {
                JobPage page = flowable.listJobs(engine, CallPriority.INTERACTIVE, kind, query, offset, asked);
                List<JobRecord> data = page == null ? List.of() : page.dataOrEmpty();
                if (data.stream().anyMatch(job -> contradicts(job, filters))) {
                    filterIgnored.add(engine.id());
                    continue;
                }
                long total = page == null ? 0 : page.total();
                boolean moreBehind = data.size() >= asked && offset + data.size() < total && depthLeft > asked;
                windows.add(new Window(engine.id(), walled ? List.of() : data, offset, total, !walled && moreBehind));
            } catch (RuntimeException e) {
                capped.add(engine.id());
                nextOffsets.put(engine.id(), offset); // the next page asks it again from here
            }
        }

        List<JobRow> rows = merge(windows, pageSize, cutoff);
        List<EnginePosition> positions = new ArrayList<>();
        boolean more = false;
        for (Window window : windows) {
            positions.add(new EnginePosition(window.engineId, window.read(), window.total));
            nextOffsets.put(window.engineId, window.read());
            more |= window.hasHead() || window.moreBehind;
            if (window.read() < window.total) {
                capped.add(window.engineId);
            }
        }
        String nextCursor = more
                ? new PagingCursor(PagingCursor.VERSION, now, listKey, sortBy, "asc", nextOffsets, null, List.of())
                        .encode()
                : null;
        return new JobsPage(kind.name(), rows, capped.stream().sorted().toList(), filterIgnored, positions, nextCursor);
    }

    /** The per-engine positions of a cursor, or none. 400 on a cursor of another list, before any read. */
    private Map<String, Integer> offsetsOf(String cursor, String listKey, String sortBy, long now) {
        if (cursor == null || cursor.isBlank()) {
            return Map.of();
        }
        Map<String, Integer> depthCaps = new HashMap<>();
        registry.all().forEach(engine -> depthCaps.put(engine.id(), engine.deepPagingMaxDepthOrDefault()));
        PagingCursor decoded = PagingCursor.decode(cursor);
        // This list reads the whole registry, so its cursor names more engines than a search may.
        int maxEngines = Math.max(MAX_REGISTERED_ENGINES, depthCaps.size());
        decoded.validateInbound(listKey, sortBy, depthCaps, CURSOR_TTL_MILLIS, now, maxEngines);
        return decoded.offsets();
    }

    /**
     * Takes the earliest due head of the engine windows until the page is full. Only heads are
     * taken, so each engine's part is a prefix of its window and its next position is exact. A job
     * without a due date counts as earliest: databases differ in where they sort it, and this way it
     * never holds back a dated job behind it. Stops when a window with more behind it runs empty,
     * because its next job is not known.
     */
    private static List<JobRow> merge(List<Window> windows, int pageSize, Instant cutoff) {
        List<JobRow> rows = new ArrayList<>();
        while (rows.size() < pageSize && windows.stream().noneMatch(window -> window.moreBehind && !window.hasHead())) {
            Window earliest = windows.stream()
                    .filter(Window::hasHead)
                    .min(Comparator.comparing(Window::headDue, Comparator.nullsFirst(Comparator.naturalOrder())))
                    .orElse(null);
            if (earliest == null) {
                break;
            }
            JobRecord job = earliest.take();
            if (cutoff == null || olderThan(job, cutoff)) {
                rows.add(row(earliest.engineId, job));
            }
        }
        return rows;
    }

    private static JobRow row(String engineId, JobRecord job) {
        return new JobRow(
                engineId,
                job.id(),
                job.processInstanceId(),
                job.elementId(),
                job.dueDate(),
                job.createTime(),
                job.exceptionMessage(),
                job.lockOwner(),
                job.retries(),
                job.processDefinitionId());
    }

    /** One engine's window of jobs, from its position, and how many of them the page took. */
    private static final class Window {
        private final String engineId;
        private final List<JobRecord> jobs;
        private final int offset;
        private final long total;
        private final boolean moreBehind;
        private int taken;

        Window(String engineId, List<JobRecord> jobs, int offset, long total, boolean moreBehind) {
            this.engineId = engineId;
            this.jobs = jobs;
            this.offset = offset;
            this.total = total;
            this.moreBehind = moreBehind;
        }

        boolean hasHead() {
            return taken < jobs.size();
        }

        Instant headDue() {
            return instantOf(jobs.get(taken).dueDate());
        }

        JobRecord take() {
            return jobs.get(taken++);
        }

        int read() {
            return offset + taken;
        }
    }

    private static JobLaneKind laneOf(String lane) {
        return switch (lane.toLowerCase(java.util.Locale.ROOT)) {
            case "timer" -> JobLaneKind.TIMER;
            case "suspended" -> JobLaneKind.SUSPENDED;
            case "deadletter" -> JobLaneKind.DEADLETTER;
            case "history" -> JobLaneKind.HISTORY;
            default -> JobLaneKind.EXECUTABLE;
        };
    }

    /** True when the engine cannot have applied a pushed-down filter to this row. */
    private static boolean contradicts(JobRecord job, Map<String, String> filters) {
        String element = filters.get("elementId");
        String definition = filters.get("processDefinitionId");
        return (element != null && !element.equals(job.elementId()))
                || (definition != null && !definition.equals(job.processDefinitionId()))
                || (filters.containsKey("dueBefore") && job.dueDate() == null);
    }

    private static boolean olderThan(JobRecord job, Instant cutoff) {
        Instant created = instantOf(job.createTime());
        return created != null && created.isBefore(cutoff);
    }

    private static Instant instantOf(String stamp) {
        if (stamp == null) {
            return null;
        }
        try {
            return Instant.parse(stamp);
        } catch (RuntimeException e) {
            return null;
        }
    }

    /**
     * {@code positions}: one entry per engine that answered. {@code nextCursor}: null when no engine
     * that answered has a further job within its depth cap.
     */
    public record JobsPage(
            String lane,
            List<JobRow> rows,
            List<String> cappedEngines,
            List<String> filterIgnoredEngines,
            List<EnginePosition> positions,
            String nextCursor) {}

    /** Jobs of the engine's list read up to and including this page, and how many the list has. */
    public record EnginePosition(String engineId, int read, long total) {}

    public record JobRow(
            String engineId,
            String jobId,
            String processInstanceId,
            String elementId,
            String dueDate,
            String createTime,
            String exceptionMessage,
            String lockOwner,
            Integer retries,
            String processDefinitionId) {}
}
