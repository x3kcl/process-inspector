package io.inspector.api;

import io.inspector.client.GuardedCaller.CallPriority;
import io.inspector.client.JobPage;
import io.inspector.client.JobRecord;
import io.inspector.client.ProcessApiClient;
import io.inspector.client.ProcessApiClient.JobLaneKind;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.registry.EngineRegistry;
import io.inspector.security.ReadScopeGate;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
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
 * Cross-engine job browse (#515). One page per engine, then a local age filter. The total is a
 * lower bound when an engine's page is shorter than its reported total. Optional narrowing (#901):
 * one engine, a due window and a definition id, the last two pushed down to the engine. #979 adds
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
        List<JobRow> rows = new ArrayList<>();
        List<String> capped = new ArrayList<>();
        List<String> filterIgnored = new ArrayList<>();
        for (EngineConfig engine : registry.all()) {
            if (readable != null && !readable.contains(engine.id())) {
                continue;
            }
            if (engineId != null && !engineId.isBlank() && !engineId.equals(engine.id())) {
                continue; // after the read-scope check: an unreadable named engine stays silently narrowed
            }
            try {
                JobPage page = flowable.listJobs(engine, CallPriority.INTERACTIVE, kind, filters, 0, pageSize);
                List<JobRecord> data = page == null ? List.of() : page.dataOrEmpty();
                if (data.stream().anyMatch(job -> contradicts(job, filters))) {
                    filterIgnored.add(engine.id());
                    continue;
                }
                if (page != null && page.total() > data.size()) {
                    capped.add(engine.id());
                }
                for (JobRecord job : data) {
                    if (cutoff != null && !olderThan(job, cutoff)) {
                        continue;
                    }
                    rows.add(new JobRow(
                            engine.id(),
                            job.id(),
                            job.processInstanceId(),
                            job.elementId(),
                            job.dueDate(),
                            job.createTime(),
                            job.exceptionMessage(),
                            job.lockOwner(),
                            job.retries(),
                            job.processDefinitionId()));
                }
            } catch (RuntimeException e) {
                capped.add(engine.id());
            }
        }
        return new JobsPage(kind.name(), rows, capped, filterIgnored);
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
        String stamp = job.createTime();
        if (stamp == null) {
            return false;
        }
        try {
            return Instant.parse(stamp).isBefore(cutoff);
        } catch (RuntimeException e) {
            return false;
        }
    }

    public record JobsPage(
            String lane, List<JobRow> rows, List<String> cappedEngines, List<String> filterIgnoredEngines) {}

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
