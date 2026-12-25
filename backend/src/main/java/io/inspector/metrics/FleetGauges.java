package io.inspector.metrics;

import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.incident.IncidentEpisodeRepository;
import io.inspector.incident.IncidentRepository;
import io.inspector.incident.IncidentState;
import io.inspector.registry.EngineHealth;
import io.inspector.registry.EngineHealth.JobLanes;
import io.inspector.registry.EngineRegistry;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.MultiGauge;
import io.micrometer.core.instrument.MultiGauge.Row;
import io.micrometer.core.instrument.Tags;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Fleet and incident gauges for Prometheus (P-70). Everything here is read from state the BFF
 * already holds: the health map the probe cycle fills ({@link EngineRegistry#healthOf}) and three
 * cheap ledger queries. It makes no engine call, and the database is read on this schedule, never
 * per scrape.
 *
 * <p>A lane count is exported only while it is a measurement: an engine that is unreachable, has
 * no lane counts, or whose last probe is older than {@link #STALE_AFTER} loses its lane series
 * (the series goes absent, it does not freeze at the last value). {@code inspector_engine_reachable}
 * stays present for every enabled engine and reads 0 in those cases, so an alert has a series to
 * fire on.
 */
@Component
public class FleetGauges {

    /** A health result older than this is not exported as current: four probe cycles of 30 s. */
    static final Duration STALE_AFTER = Duration.ofMinutes(2);

    private final EngineRegistry registry;
    private final IncidentRepository incidents;
    private final IncidentEpisodeRepository episodes;
    private final Clock clock;
    private final MultiGauge lanes;
    private final MultiGauge reachable;
    private final MultiGauge incidentCounts;
    private final MultiGauge oldestOpenAge;

    public FleetGauges(
            EngineRegistry registry,
            IncidentRepository incidents,
            IncidentEpisodeRepository episodes,
            Clock clock,
            MeterRegistry metrics) {
        this.registry = registry;
        this.incidents = incidents;
        this.episodes = episodes;
        this.clock = clock;
        this.lanes = MultiGauge.builder("inspector_engine_job_lane")
                .description("Jobs per engine and lane, from the last health probe")
                .register(metrics);
        this.reachable = MultiGauge.builder("inspector_engine_reachable")
                .description("1 when the last health probe reached the engine and is not stale, else 0")
                .register(metrics);
        this.incidentCounts = MultiGauge.builder("inspector_incidents")
                .description("Incidents in the ledger per state")
                .register(metrics);
        this.oldestOpenAge = MultiGauge.builder("inspector_incident_oldest_open_age_seconds")
                .description("Age of the oldest incident episode that is still open; absent when none is")
                .register(metrics);
    }

    @Scheduled(initialDelay = 5_000, fixedDelay = 30_000)
    public void refresh() {
        refreshEngines();
        refreshIncidents();
    }

    private void refreshEngines() {
        long staleBefore = clock.millis() - STALE_AFTER.toMillis();
        List<Row<?>> laneRows = new ArrayList<>();
        List<Row<?>> reachableRows = new ArrayList<>();
        for (EngineConfig engine : registry.all()) {
            EngineHealth health = registry.healthOf(engine.id());
            boolean current = health.reachable() && health.checkedAtEpochMs() >= staleBefore;
            reachableRows.add(Row.of(Tags.of("engineId", engine.id()), current ? 1 : 0));
            JobLanes counts = health.jobLanes();
            if (!current || counts == null) {
                continue;
            }
            laneRows.add(lane(engine.id(), "executable", counts.executable()));
            laneRows.add(lane(engine.id(), "timer", counts.timer()));
            laneRows.add(lane(engine.id(), "suspended", counts.suspended()));
            laneRows.add(lane(engine.id(), "deadletter", counts.deadletter()));
            if (counts.history() != null) {
                laneRows.add(lane(engine.id(), "history", counts.history()));
            }
        }
        lanes.register(laneRows, true);
        reachable.register(reachableRows, true);
    }

    private void refreshIncidents() {
        List<Row<?>> stateRows = new ArrayList<>();
        for (IncidentState state : IncidentState.values()) {
            stateRows.add(Row.of(Tags.of("state", state.name()), incidents.countByState(state)));
        }
        incidentCounts.register(stateRows, true);
        Instant now = clock.instant();
        List<Row<?>> ageRows = episodes.oldestLiveStartedAt()
                .<List<Row<?>>>map(start -> List.of(
                        Row.of(Tags.empty(), Duration.between(start, now).toSeconds())))
                .orElse(List.of());
        oldestOpenAge.register(ageRows, true);
    }

    private static Row<?> lane(String engineId, String lane, long count) {
        return Row.of(Tags.of("engineId", engineId, "lane", lane), count);
    }
}
