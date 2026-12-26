package io.inspector.registry;

import io.github.resilience4j.circuitbreaker.CallNotPermittedException;
import io.inspector.api.MdcPropagatingExecutors;
import io.inspector.client.DmnApiClient;
import io.inspector.client.EngineInfoRecord;
import io.inspector.client.GuardedCaller.CallPriority;
import io.inspector.client.JobRecord;
import io.inspector.client.ProcessApiClient;
import io.inspector.client.ProcessApiClient.JobLaneKind;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.registry.EngineHealth.JobLanes;
import io.inspector.snapshot.SnapshotCountRepository;
import io.inspector.snapshot.SnapshotLane;
import io.inspector.snapshot.StartByKeyRepository;
import io.inspector.snapshot.ThroughputBoard;
import io.inspector.snapshot.ThroughputBoard.ThroughputTile;
import io.inspector.snapshot.ThroughputWindows;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import jakarta.annotation.PreDestroy;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Future;
import java.util.concurrent.Semaphore;
import java.util.function.BooleanSupplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

/**
 * The Stage 0 health probe: on boot and every 30s, fan out over all registered engines
 * on virtual threads and aggregate per engine — reachability/version, capability flags
 * (ARCHITECTURE §2.5), the four job-lane counts and the two executor-starvation alarms.
 *
 * All engine calls are size=1/count-only (Stage 0 never reuses the grid-search plan) and
 * run through the client's per-engine circuit breakers; an open breaker degrades that
 * engine's entry, never the whole cycle. Only the reachability call and the cached capability
 * probes use the interactive lane; the job-lane, age and overdue legs run on the BACKGROUND
 * (sampler) lane so the periodic sweep never takes the permits a search is waiting on.
 */
@Service
public class EngineHealthService {

    private static final Logger log = LoggerFactory.getLogger(EngineHealthService.class);

    /** Flowable serializes dates as ISO-8601 with non-colon offsets, e.g. 2026-07-06T10:00:00.000+0000. */
    private static final DateTimeFormatter FLOWABLE_DATE = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSSZ");

    private final EngineRegistry registry;
    private final ProcessApiClient flowable;
    private final DmnApiClient dmn;
    private final Clock clock;
    private final SnapshotCountRepository snapshots;
    private final StartByKeyRepository startKeys;
    private final Map<String, HealthAdvisor.Hold> advice = new ConcurrentHashMap<>();
    private final ExecutorService probePool = MdcPropagatingExecutors.newVirtualThreadPerTaskExecutor();
    /**
     * Last definite capability answers per engine (activity history, IDM, DMN history); never holds a failed
     * probe. No lock spans the HTTP call.
     */
    private final Map<String, Map<Capability, CapabilityAnswer>> capabilityAnswers = new ConcurrentHashMap<>();

    private final Duration historyProbeTtl;

    /** Epoch ms of the last probe per engine that was reachable without an error. In memory: lost on restart. */
    private final Map<String, Long> lastSuccess = new ConcurrentHashMap<>();

    private enum Capability {
        ACTIVITY_HISTORY,
        IDM,
        DMN_HISTORY
    }

    private record CapabilityAnswer(String version, boolean present, Instant probedAt) {}

    /** Default re-probe interval; the history level only changes on an engine restart or redeploy. */
    static final Duration DEFAULT_HISTORY_PROBE_TTL = Duration.ofHours(6);

    /** Engines probed at once in one cycle, so a large fleet cannot take every pooled connection. */
    static final int DEFAULT_PROBE_PARALLELISM = 8;

    /** Own bound for the health cycle; not the search fan-out's slots. */
    private final Semaphore probeSlots;

    private final Timer cycleTimer;

    public EngineHealthService(
            EngineRegistry registry,
            ProcessApiClient flowable,
            DmnApiClient dmn,
            Clock clock,
            SnapshotCountRepository snapshots,
            StartByKeyRepository startKeys) {
        this(registry, flowable, dmn, clock, snapshots, startKeys, DEFAULT_HISTORY_PROBE_TTL);
    }

    public EngineHealthService(
            EngineRegistry registry,
            ProcessApiClient flowable,
            DmnApiClient dmn,
            Clock clock,
            SnapshotCountRepository snapshots,
            StartByKeyRepository startKeys,
            Duration historyProbeTtl) {
        this(
                registry,
                flowable,
                dmn,
                clock,
                snapshots,
                startKeys,
                historyProbeTtl,
                DEFAULT_PROBE_PARALLELISM,
                new SimpleMeterRegistry());
    }

    @Autowired
    public EngineHealthService(
            EngineRegistry registry,
            ProcessApiClient flowable,
            DmnApiClient dmn,
            Clock clock,
            SnapshotCountRepository snapshots,
            StartByKeyRepository startKeys,
            @Value("${inspector.health.activity-history-probe-ttl:PT6H}") Duration historyProbeTtl,
            @Value("${inspector.health.probe-parallelism:8}") int probeParallelism,
            MeterRegistry metrics) {
        this.historyProbeTtl = historyProbeTtl;
        this.registry = registry;
        this.flowable = flowable;
        this.dmn = dmn;
        this.clock = clock;
        this.snapshots = snapshots;
        this.startKeys = startKeys;
        this.probeSlots = new Semaphore(Math.max(1, probeParallelism));
        this.cycleTimer = Timer.builder("health_probe_cycle_seconds")
                .description("Duration of one health probe cycle over all engines")
                .register(metrics);
    }

    /** fixedDelay is measured from cycle completion, so slow probes never overlap. */
    @Scheduled(initialDelay = 2_000, fixedDelay = 30_000)
    public void probeAll() {
        cycleTimer.record(this::probeCycle);
    }

    private void probeCycle() {
        Map<String, Future<EngineHealth>> futures = new LinkedHashMap<>();
        for (EngineConfig engine : registry.all()) {
            futures.put(engine.id(), probePool.submit(() -> {
                probeSlots.acquire();
                try {
                    return probeTimed(engine); // inside the slot: the wait for it is not probe time
                } finally {
                    probeSlots.release();
                }
            }));
        }
        futures.forEach((engineId, future) -> {
            try {
                registry.updateHealth(engineId, future.get());
            } catch (Exception ex) {
                log.warn("Health probe for {} died unexpectedly: {}", engineId, ex.toString());
                registry.updateHealth(engineId, died(engineId, ex));
            }
        });
    }

    /**
     * Re-probe ONE engine now (v2 Registry CRUD S3 reload seam): after a registry edit commits, the
     * reload listener calls this so the health strip reflects the new endpoint without waiting up to
     * 30s for the next scheduled cycle. A read-only probe (version + lanes), never a mutating call.
     * Silently no-ops if the id left the registry (disabled→removed) between commit and reload.
     */
    public void reprobe(String engineId) {
        EngineConfig engine = registry.all().stream()
                .filter(e -> e.id().equals(engineId))
                .findFirst()
                .orElse(null);
        if (engine == null) {
            capabilityAnswers.remove(engineId);
            lastSuccess.remove(engineId);
            return; // not an enabled engine (disabled/removed) — nothing to probe
        }
        capabilityAnswers.remove(engineId); // the endpoint may have changed: do not reuse the old answer
        try {
            registry.updateHealth(engineId, probeTimed(engine));
        } catch (Exception ex) {
            log.warn("Re-probe after registry change for {} failed: {}", engineId, ex.toString());
            registry.updateHealth(engineId, died(engineId, ex));
        }
    }

    /** One probe with its duration and the engine's last success (#878). */
    EngineHealth probeTimed(EngineConfig engine) {
        long startedAt = clock.millis();
        EngineHealth health = probeOne(engine);
        if (health.reachable() && health.error() == null) {
            lastSuccess.put(engine.id(), health.checkedAtEpochMs());
        }
        return health.withProbe(clock.millis() - startedAt, lastSuccess.get(engine.id()));
    }

    private EngineHealth died(String engineId, Exception ex) {
        return EngineHealth.unreachable(rootMessage(ex), clock.millis()).withProbe(null, lastSuccess.get(engineId));
    }

    /** Package-private so tests can drive one deterministic probe without the schedule. */
    EngineHealth probeOne(EngineConfig engine) {
        String version;
        try {
            EngineInfoRecord info = flowable.engineInfo(engine, CallPriority.INTERACTIVE);
            version = info != null && info.version() != null ? info.version() : "unknown";
        } catch (CallNotPermittedException open) {
            capabilityAnswers.remove(engine.id());
            return EngineHealth.unreachable("circuit open — engine shedding load", clock.millis());
        } catch (Exception ex) {
            log.debug("Health probe failed for {}: {}", engine.id(), ex.toString());
            capabilityAnswers.remove(engine.id()); // unreachable → re-probe once it is back
            return EngineHealth.unreachable(rootMessage(ex), clock.millis());
        }

        // Reachable. Later legs degrade the entry instead of blanking it.
        try {
            boolean idm = false;
            try {
                idm = capability(
                        engine, version, Capability.IDM, () -> flowable.probeIdm(engine, CallPriority.INTERACTIVE));
            } catch (RuntimeException ex) {
                log.debug("IDM probe skipped for {}: {}", engine.id(), ex.toString());
            }
            boolean dmnHistory = false;
            try {
                dmnHistory = capability(
                        engine, version, Capability.DMN_HISTORY, () -> dmn.probe(engine, CallPriority.INTERACTIVE));
            } catch (RuntimeException ex) {
                log.debug("DMN probe skipped for {}: {}", engine.id(), ex.toString());
            }
            EngineCapabilities capabilities = EngineCapabilities.fromVersion(version, activityHistory(engine, version))
                    .withIdm(idm)
                    .withDmnHistory(dmnHistory);
            Long history = historyCount(engine);
            Long historyAge = history != null && history > 0 ? oldestHistoryAgeSec(engine) : null;
            JobLanes lanes = new JobLanes(
                    flowable.countJobs(engine, CallPriority.BACKGROUND, JobLaneKind.EXECUTABLE),
                    flowable.countJobs(engine, CallPriority.BACKGROUND, JobLaneKind.TIMER),
                    flowable.countJobs(engine, CallPriority.BACKGROUND, JobLaneKind.SUSPENDED),
                    flowable.countJobs(engine, CallPriority.BACKGROUND, JobLaneKind.DEADLETTER),
                    history);
            Long oldestAgeSec = oldestExecutableJobAgeSec(engine, lanes.executable());
            long overdueTimers = flowable.countOverdueTimers(
                    engine,
                    CallPriority.BACKGROUND,
                    clock.instant().minusSeconds(engine.alarmsOrDefault().overdueTimerGraceSOrDefault()));
            ThroughputBoard board = board(engine.id());
            ThroughputTile starts10 = board.starts10m();
            EngineHealth measured = new EngineHealth(
                    true,
                    version,
                    null,
                    clock.millis(),
                    capabilities,
                    lanes,
                    oldestAgeSec,
                    overdueTimers,
                    historyAge,
                    null,
                    null,
                    starts10.current(),
                    starts10.reference(),
                    board);
            HealthAdvisor.Hold hold = HealthAdvisor.step(
                    advice.get(engine.id()), HealthAdvisor.raw(measured, starts10.current(), starts10.reference()));
            advice.put(engine.id(), hold);
            return new EngineHealth(
                    true,
                    version,
                    null,
                    clock.millis(),
                    capabilities,
                    lanes,
                    oldestAgeSec,
                    overdueTimers,
                    historyAge,
                    hold.level().name(),
                    hold.text(),
                    starts10.current(),
                    starts10.reference(),
                    board);
        } catch (Exception ex) {
            log.debug("Lane/capability probe degraded for {}: {}", engine.id(), ex.toString());
            return new EngineHealth(
                    true,
                    version,
                    "reachable, but lane/capability probe failed: " + rootMessage(ex),
                    clock.millis(),
                    null,
                    null,
                    null,
                    null);
        }
    }

    /**
     * The activity-history probe is an unfiltered count over the engine's activity-history table, and the IDM
     * and DMN answers are as static, so each is cached per engine: re-asked only with no answer yet, a changed
     * engine version, or an expired TTL (unreachable and registry edits drop the answers). A probe that throws
     * is not cached; the next sweep retries it.
     */
    private boolean capability(EngineConfig engine, String version, Capability capability, BooleanSupplier probe) {
        Instant now = clock.instant();
        Map<Capability, CapabilityAnswer> answers =
                capabilityAnswers.computeIfAbsent(engine.id(), id -> new ConcurrentHashMap<>());
        CapabilityAnswer cached = answers.get(capability);
        if (cached != null
                && cached.version().equals(version)
                && now.isBefore(cached.probedAt().plus(historyProbeTtl))) {
            return cached.present();
        }
        boolean present = probe.getAsBoolean();
        answers.put(capability, new CapabilityAnswer(version, present, now));
        return present;
    }

    private boolean activityHistory(EngineConfig engine, String version) {
        return capability(
                engine,
                version,
                Capability.ACTIVITY_HISTORY,
                () -> flowable.probeActivityHistory(engine, CallPriority.INTERACTIVE));
    }

    /** Age of the oldest executable job (dueDate, falling back to createTime), floored at 0. */
    private Long oldestExecutableJobAgeSec(EngineConfig engine, long executableCount) {
        if (executableCount == 0) {
            return null;
        }
        JobRecord job = flowable.oldestExecutableJob(engine, CallPriority.BACKGROUND);
        if (job == null) {
            return null;
        }
        Instant reference = parseFlowableDate(job.dueDate());
        if (reference == null) {
            reference = parseFlowableDate(job.createTime());
        }
        if (reference == null) {
            return null;
        }
        return Math.max(0, Duration.between(reference, clock.instant()).toSeconds());
    }

    /** Null when the route is missing or the call fails. Never a fabricated 0. */
    private Long historyCount(EngineConfig engine) {
        try {
            return flowable.countJobsIfSupported(engine, CallPriority.BACKGROUND, JobLaneKind.HISTORY);
        } catch (RuntimeException e) {
            log.debug("History lane unavailable for {}: {}", engine.id(), e.toString());
            return null;
        }
    }

    private Long oldestHistoryAgeSec(EngineConfig engine) {
        JobRecord job = flowable.oldestHistoryJob(engine, CallPriority.BACKGROUND);
        if (job == null) {
            return null;
        }
        Instant created = parseFlowableDate(job.createTime());
        if (created == null) {
            return null;
        }
        return Math.max(0, Duration.between(created, clock.instant()).toSeconds());
    }

    /** Reads the snapshot store only. An empty series is "no history yet", not a zero trend. */
    private ThroughputBoard board(String engineId) {
        Instant since = clock.instant().minus(Duration.ofDays(8));
        ThroughputTile empty = new ThroughputTile(null, null);
        try {
            List<Object[]> totals =
                    startKeys.totalsSince(engineId, clock.instant().minus(Duration.ofMinutes(10)));
            List<String> keys = totals == null
                    ? List.of()
                    : totals.stream()
                            .limit(10)
                            .map(row -> String.valueOf(row[0]))
                            .toList();
            Integer flag = startKeys.cappedSince(engineId, clock.instant().minus(Duration.ofMinutes(10)));
            ThroughputWindows windows = ThroughputWindows.of(snapshots.windowSums(engineId, since));
            return new ThroughputBoard(
                    windows.tile(SnapshotLane.PROC_STARTED, 10),
                    windows.tile(SnapshotLane.PROC_STARTED, 60),
                    windows.tile(SnapshotLane.PROC_STARTED, 1440),
                    windows.tile(SnapshotLane.PROC_FINISHED, 10),
                    windows.tile(SnapshotLane.TASK_CREATED, 10),
                    windows.tile(SnapshotLane.TASK_COMPLETED, 10),
                    windows.tile(SnapshotLane.CASE_STARTED, 10),
                    keys,
                    flag != null && flag > 0);
        } catch (RuntimeException e) {
            log.debug("Throughput read failed for {}: {}", engineId, e.toString());
            return new ThroughputBoard(empty, empty, empty, empty, empty, empty, empty, List.of(), false);
        }
    }

    public static Instant parseFlowableDate(Object value) {
        if (value == null) {
            return null;
        }
        String text = value.toString();
        try {
            return Instant.parse(text); // 2026-07-06T10:00:00Z
        } catch (Exception ignored) {
            /* fall through */
        }
        try {
            return OffsetDateTime.parse(text).toInstant(); // ...+02:00
        } catch (Exception ignored) {
            /* fall through */
        }
        try {
            return OffsetDateTime.parse(text, FLOWABLE_DATE).toInstant(); // ...+0000
        } catch (Exception ignored) {
            return null;
        }
    }

    private static String rootMessage(Throwable t) {
        Throwable root = t;
        while (root.getCause() != null && root.getCause() != root) {
            root = root.getCause();
        }
        return root.getMessage() != null ? root.getMessage() : root.toString();
    }

    @PreDestroy
    void shutdown() {
        probePool.shutdownNow();
    }
}
