package io.inspector.triage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import io.inspector.client.JobPage;
import io.inspector.client.JobRecord;
import io.inspector.client.ProcessApiClient;
import io.inspector.client.ProcessApiClient.JobLaneKind;
import io.inspector.client.ProcessInstancePage;
import io.inspector.config.InspectorProperties;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.config.InspectorProperties.Triage;
import io.inspector.dto.TriageDashboardResponse;
import io.inspector.dto.TriageDashboardResponse.DefinitionFailure;
import io.inspector.registry.EngineCapabilities;
import io.inspector.registry.EngineHealth;
import io.inspector.registry.EngineRegistry;
import io.inspector.support.TestEngines;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * P-34a (#912): the Stage-0 dashboard reports, per engine and definition version, how many
 * instances are FAILED (distinct instances with a dead-letter job) and the create time of the
 * oldest dead-letter job. Built from the dead-letter scan the aggregation already runs: the
 * mocked client proves that no engine call is added. The reduction is plain grouping over job
 * rows; the wire shape of those rows stays pinned by {@code TriageAggregationServiceTest}.
 */
class TriageDefinitionFailuresTest {

    private static final Clock CLOCK = Clock.fixed(Instant.parse("2026-11-12T08:00:00Z"), ZoneOffset.UTC);

    private final EngineRegistry registry = mock(EngineRegistry.class);
    private final ProcessApiClient client = mock(ProcessApiClient.class);
    private final EngineConfig engine =
            TestEngines.builder("engine-t", "http://unused").build();

    private static JobRecord job(String id, String instanceId, String definitionId, String created, String scope) {
        return new JobRecord(
                id,
                instanceId,
                definitionId,
                null,
                null,
                null,
                "boom",
                0,
                created,
                null,
                null,
                scope,
                null,
                null,
                null,
                null);
    }

    private static JobPage page(long total, JobRecord... jobs) {
        return new JobPage(List.of(jobs), total, 0, jobs.length);
    }

    private void lane(EngineConfig on, JobLaneKind lane, JobPage page) {
        when(client.listJobs(eq(on), any(), eq(lane), any(), anyInt(), anyInt()))
                .thenReturn(page);
    }

    private TriageDashboardResponse aggregate(EngineConfig... engines) {
        when(registry.all()).thenReturn(List.of(engines));
        when(registry.healthOf(anyString()))
                .thenReturn(new EngineHealth(
                        true,
                        "6.8.0",
                        null,
                        0,
                        new EngineCapabilities(true, true, true, true, true),
                        null,
                        null,
                        null));
        when(client.queryRuntimeProcessInstances(any(), any(), any())).thenReturn(ProcessInstancePage.empty());
        when(client.queryHistoricProcessInstances(any(), any(), any())).thenReturn(ProcessInstancePage.empty());
        InspectorProperties props = new InspectorProperties(4, 10, new Triage(null, null, 0, null), null, List.of());
        return new TriageAggregationService(registry, client, props, CLOCK).aggregate();
    }

    /** The scenario of the issue: p1 holds two dead-letter jobs, p2 one, all on orderFlow v3. */
    private void orderFlowFailures(long deadletterTotal) {
        lane(
                engine,
                JobLaneKind.DEADLETTER,
                page(
                        deadletterTotal,
                        job("j1", "p1", "orderFlow:3:x", "2026-11-10T08:00:00.000+00:00", "bpmn"),
                        // The oldest job: 07:00 UTC, although its text sorts after j1's.
                        job("j2", "p1", "orderFlow:3:x", "2026-11-10T09:00:00.000+02:00", null),
                        job("j3", "p2", "orderFlow:3:x", "2026-11-11T08:00:00.000+00:00", null),
                        job("j4", "p3", "orderFlow:2:w", "2026-11-09T08:00:00.000+00:00", null),
                        job("j5", "p4", "billing:1:z", null, null),
                        // CMMN rows share the job tables: an orphan, and one with an explicit scope.
                        job("c1", null, null, "2026-11-01T08:00:00.000+00:00", null),
                        job("c2", "p5", "orderFlow:3:x", "2026-11-01T08:00:00.000+00:00", "cmmn")));
        lane(
                engine,
                JobLaneKind.TIMER,
                page(1, job("t1", "p6", "retryFlow:1:y", "2026-11-01T08:00:00.000+00:00", null)));
        lane(engine, JobLaneKind.EXECUTABLE, JobPage.empty());
    }

    @Test
    void countsDistinctFailedInstancesAndTheOldestDeadLetterJobPerDefinitionVersion() {
        orderFlowFailures(7);

        TriageDashboardResponse dashboard = aggregate(engine);

        assertThat(dashboard.definitionFailures()).containsOnlyKeys("engine-t");
        // Key then version; the retrying timer job and both CMMN rows are absent.
        assertThat(dashboard.definitionFailures().get("engine-t"))
                .containsExactly(
                        new DefinitionFailure("billing", 1, 1, null),
                        new DefinitionFailure("orderFlow", 2, 1, "2026-11-09T08:00:00Z"),
                        new DefinitionFailure("orderFlow", 3, 2, "2026-11-10T07:00:00Z"));
        // The sum equals the FAILED status count: the same rule, split by definition.
        assertThat(dashboard.statusCounts()).containsEntry("FAILED", 4L);
    }

    @Test
    void addsNoEngineCall() {
        orderFlowFailures(7);

        TriageDashboardResponse dashboard = aggregate(engine);

        assertThat(dashboard.definitionFailures()).containsOnlyKeys("engine-t");
        verify(client, times(1)).listJobs(eq(engine), any(), eq(JobLaneKind.DEADLETTER), any(), anyInt(), anyInt());
        verify(client, times(3)).listJobs(any(), any(), any(), any(), anyInt(), anyInt());
    }

    @Test
    void aCappedDeadLetterScanStaysMarkedByTheExistingFlag() {
        orderFlowFailures(500); // the engine holds more dead-letter jobs than the page returned

        TriageDashboardResponse dashboard = aggregate(engine);

        assertThat(dashboard.definitionFailures()).containsOnlyKeys("engine-t");
        assertThat(dashboard.definitionFailures().get("engine-t")).hasSize(3);
        assertThat(dashboard.perEngine().get("engine-t").deadletterTruncated()).isTrue();
    }

    @Test
    void anEngineWithoutFailuresHasAnEmptyListAndAFailedEngineHasNoEntry() {
        EngineConfig down = TestEngines.builder("engine-down", "http://unused").build();
        for (JobLaneKind lane : List.of(JobLaneKind.DEADLETTER, JobLaneKind.TIMER, JobLaneKind.EXECUTABLE)) {
            lane(engine, lane, JobPage.empty());
        }
        when(client.listJobs(eq(down), any(), any(), any(), anyInt(), anyInt()))
                .thenThrow(new IllegalStateException("connection refused"));

        TriageDashboardResponse dashboard = aggregate(engine, down);

        // Unknown is not zero: the failed engine is left out instead of reported as clean.
        assertThat(dashboard.definitionFailures()).containsOnlyKeys("engine-t");
        assertThat(dashboard.definitionFailures().get("engine-t")).isEmpty();
        assertThat(dashboard.perEngine().get("engine-down").ok()).isFalse();
    }
}
