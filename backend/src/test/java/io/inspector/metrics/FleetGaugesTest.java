package io.inspector.metrics;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import io.inspector.config.InspectorProperties;
import io.inspector.incident.IncidentEpisodeRepository;
import io.inspector.incident.IncidentRepository;
import io.inspector.incident.IncidentState;
import io.inspector.registry.EngineHealth;
import io.inspector.registry.EngineHealth.JobLanes;
import io.inspector.registry.EngineRegistry;
import io.inspector.support.TestEngines;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.Meter;
import io.micrometer.core.instrument.Tag;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;

/** P-70: fleet and incident gauges come from cached state and never show a count nobody measured. */
class FleetGaugesTest {

    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");
    private static final String LANE = "inspector_engine_job_lane";
    private static final String REACHABLE = "inspector_engine_reachable";
    private static final String INCIDENTS = "inspector_incidents";
    private static final String OLDEST = "inspector_incident_oldest_open_age_seconds";

    private final SimpleMeterRegistry metrics = new SimpleMeterRegistry();
    private final EngineRegistry registry = new EngineRegistry(new InspectorProperties(
            null,
            null,
            null,
            null,
            List.of(
                    TestEngines.engine("orders", "http://localhost:1"),
                    TestEngines.engine("billing", "http://localhost:2"))));
    private final IncidentRepository incidents = mock(IncidentRepository.class);
    private final IncidentEpisodeRepository episodes = mock(IncidentEpisodeRepository.class);
    private final FleetGauges gauges =
            new FleetGauges(registry, incidents, episodes, Clock.fixed(NOW, ZoneOffset.UTC), metrics);

    private static EngineHealth healthy(JobLanes lanes, long checkedAtMs) {
        return new EngineHealth(true, "7.1.0", null, checkedAtMs, null, lanes, null, null);
    }

    private Double lane(String engineId, String lane) {
        Gauge gauge =
                metrics.find(LANE).tag("engineId", engineId).tag("lane", lane).gauge();
        return gauge == null ? null : gauge.value();
    }

    private Double reachable(String engineId) {
        Gauge gauge = metrics.find(REACHABLE).tag("engineId", engineId).gauge();
        return gauge == null ? null : gauge.value();
    }

    private Double incidentCount(String state) {
        Gauge gauge = metrics.find(INCIDENTS).tag("state", state).gauge();
        return gauge == null ? null : gauge.value();
    }

    @Test
    void exportsTheFourLanesPerEngineAndHistoryOnlyWhenTheEngineReportsIt() {
        registry.updateHealth("orders", healthy(new JobLanes(1, 2, 3, 4), NOW.toEpochMilli()));
        registry.updateHealth("billing", healthy(new JobLanes(0, 20, 30, 40, 50L), NOW.toEpochMilli()));

        gauges.refresh();

        assertThat(lane("orders", "executable")).isEqualTo(1.0);
        assertThat(lane("orders", "timer")).isEqualTo(2.0);
        assertThat(lane("orders", "suspended")).isEqualTo(3.0);
        assertThat(lane("orders", "deadletter")).isEqualTo(4.0);
        assertThat(lane("orders", "history")).isNull();
        assertThat(lane("billing", "executable")).isEqualTo(0.0);
        assertThat(lane("billing", "history")).isEqualTo(50.0);
        assertThat(metrics.find(LANE).gauges()).hasSize(9);
        assertThat(reachable("orders")).isEqualTo(1.0);
        assertThat(reachable("billing")).isEqualTo(1.0);
    }

    @Test
    void anUnreachableEngineLosesItsLaneSeriesAndKeepsReachableAtZero() {
        registry.updateHealth("orders", healthy(new JobLanes(1, 2, 3, 4), NOW.toEpochMilli()));
        registry.updateHealth("billing", healthy(new JobLanes(5, 6, 7, 8), NOW.toEpochMilli()));
        gauges.refresh();
        assertThat(metrics.find(LANE).gauges()).hasSize(8);

        registry.updateHealth("orders", EngineHealth.unreachable("connect timed out", NOW.toEpochMilli()));
        gauges.refresh();

        assertThat(metrics.find(LANE).tag("engineId", "orders").gauges()).isEmpty();
        assertThat(reachable("orders")).isEqualTo(0.0);
        assertThat(lane("billing", "deadletter")).isEqualTo(8.0);
        assertThat(reachable("billing")).isEqualTo(1.0);
    }

    @Test
    void aReachableEngineWithoutLaneCountsExportsNoLaneSeries() {
        registry.updateHealth("orders", healthy(null, NOW.toEpochMilli()));

        gauges.refresh();

        assertThat(metrics.find(LANE).tag("engineId", "orders").gauges()).isEmpty();
        assertThat(reachable("orders")).isEqualTo(1.0);
    }

    @Test
    void healthAtTheStaleBoundStillCountsAndOneMillisecondOlderDoesNot() {
        long bound = NOW.minus(FleetGauges.STALE_AFTER).toEpochMilli();
        registry.updateHealth("orders", healthy(new JobLanes(1, 2, 3, 4), bound));
        registry.updateHealth("billing", healthy(new JobLanes(5, 6, 7, 8), bound - 1));

        gauges.refresh();

        assertThat(lane("orders", "executable")).isEqualTo(1.0);
        assertThat(reachable("orders")).isEqualTo(1.0);
        assertThat(metrics.find(LANE).tag("engineId", "billing").gauges()).isEmpty();
        assertThat(reachable("billing")).isEqualTo(0.0);
    }

    @Test
    void anEngineThatWasNeverProbedIsNotReachableAndHasNoLanes() {
        gauges.refresh();

        assertThat(metrics.find(LANE).gauges()).isEmpty();
        assertThat(reachable("orders")).isEqualTo(0.0);
        assertThat(reachable("billing")).isEqualTo(0.0);
    }

    @Test
    void anEngineThatLeftTheRegistryLosesEverySeries() {
        registry.updateHealth("orders", healthy(new JobLanes(1, 2, 3, 4), NOW.toEpochMilli()));
        gauges.refresh();
        assertThat(reachable("orders")).isEqualTo(1.0);

        registry.reload(List.of(TestEngines.engine("billing", "http://localhost:2")));
        gauges.refresh();

        assertThat(metrics.find(LANE).tag("engineId", "orders").gauges()).isEmpty();
        assertThat(reachable("orders")).isNull();
        assertThat(reachable("billing")).isEqualTo(0.0);
    }

    @Test
    void countsIncidentsInAllThreeStatesIncludingZero() {
        when(incidents.countByState(IncidentState.OPEN)).thenReturn(3L);
        when(incidents.countByState(IncidentState.REGRESSED)).thenReturn(1L);
        when(incidents.countByState(IncidentState.RESOLVED)).thenReturn(0L);

        gauges.refresh();

        assertThat(incidentCount("OPEN")).isEqualTo(3.0);
        assertThat(incidentCount("REGRESSED")).isEqualTo(1.0);
        assertThat(incidentCount("RESOLVED")).isEqualTo(0.0);
        assertThat(metrics.find(INCIDENTS).gauges()).hasSize(3);
    }

    @Test
    void oldestOpenAgeIsNowMinusTheOldestLiveEpisodeStartAndAbsentWhenNoneIsOpen() {
        when(episodes.oldestLiveStartedAt()).thenReturn(Optional.of(NOW.minusSeconds(3_600)));
        gauges.refresh();
        assertThat(metrics.find(OLDEST).gauges()).extracting(Gauge::value).containsExactly(3_600.0);

        when(episodes.oldestLiveStartedAt()).thenReturn(Optional.empty());
        gauges.refresh();
        assertThat(metrics.find(OLDEST).gauges()).isEmpty();
    }

    @Test
    void tagKeysAreExactlyStateEngineIdAndLane() {
        registry.updateHealth("orders", healthy(new JobLanes(1, 2, 3, 4, 5L), NOW.toEpochMilli()));
        when(episodes.oldestLiveStartedAt()).thenReturn(Optional.of(NOW.minusSeconds(1)));

        gauges.refresh();

        assertThat(tagKeys(LANE)).containsExactlyInAnyOrder("engineId", "lane");
        assertThat(tagKeys(REACHABLE)).containsExactly("engineId");
        assertThat(tagKeys(INCIDENTS)).containsExactly("state");
        assertThat(metrics.find(OLDEST).gauges()).hasSize(1);
        assertThat(tagKeys(OLDEST)).isEmpty();
    }

    private Set<String> tagKeys(String name) {
        return metrics.find(name).gauges().stream()
                .map(Meter::getId)
                .flatMap(id -> id.getTags().stream())
                .map(Tag::getKey)
                .collect(Collectors.toSet());
    }
}
