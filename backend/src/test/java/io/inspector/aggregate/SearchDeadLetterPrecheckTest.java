package io.inspector.aggregate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import io.inspector.audit.ProtectedInstanceRepository;
import io.inspector.client.JobPage;
import io.inspector.client.JobRecord;
import io.inspector.client.ProcessApiClient;
import io.inspector.client.ProcessApiClient.JobLaneKind;
import io.inspector.client.ProcessInstancePage;
import io.inspector.client.ProcessInstanceQuery;
import io.inspector.client.ProcessInstanceRecord;
import io.inspector.config.InspectorProperties;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.dto.ProcessInstanceRow;
import io.inspector.dto.SearchRequest;
import io.inspector.dto.SearchRequest.InstanceStatus;
import io.inspector.dto.SearchResponse;
import io.inspector.registry.EngineRegistry;
import io.inspector.support.TestEngines;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/**
 * Rung 2 (mocked engine client, #937): the grid plan asks the engine ONCE whether its dead-letter
 * queue holds anything (a {@code size=1} count, no {@code processInstanceId}) before it spends one
 * dead-letter GET per open row. Pins the calls the plan issues, not Flowable's wire shape: the
 * status join against a real engine stays with {@code SearchServiceIT}.
 */
class SearchDeadLetterPrecheckTest {

    private final EngineRegistry registry = mock(EngineRegistry.class);
    private final ProcessApiClient flowable = mock(ProcessApiClient.class);
    private final SearchService service = new SearchService(
            registry,
            flowable,
            new InspectorProperties(4, 10, null, null, null, List.of()),
            mock(ProtectedInstanceRepository.class));

    @AfterEach
    void stop() {
        service.shutdown();
    }

    /* ------------------------------ fixtures ------------------------------ */

    private static ProcessInstanceRecord open(String id) {
        return new ProcessInstanceRecord(
                id,
                null,
                null,
                "order:1:d1",
                null,
                null,
                "2026-12-01T10:00:00Z",
                null,
                null,
                null,
                false,
                null,
                null,
                null,
                null,
                null,
                null,
                null);
    }

    private static ProcessInstanceRecord ended(String id) {
        return new ProcessInstanceRecord(
                id,
                null,
                null,
                "order:1:d1",
                null,
                null,
                "2026-12-01T10:00:00Z",
                null,
                null,
                null,
                false,
                "2026-12-01T11:00:00Z",
                null,
                null,
                null,
                null,
                null,
                null);
    }

    private static JobRecord deadLetterJob(String instanceId) {
        return new JobRecord(
                "job-" + instanceId,
                instanceId,
                "order:1:d1",
                null,
                null,
                null,
                "boom",
                0,
                "2026-12-01T10:05:00Z",
                null,
                null,
                null,
                null,
                null,
                null,
                null);
    }

    private static SearchRequest request(Integer pageSize) {
        return new SearchRequest(
                List.of("engine-a"),
                List.of(InstanceStatus.ACTIVE, InstanceStatus.FAILED, InstanceStatus.COMPLETED),
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                "startTime",
                pageSize);
    }

    /**
     * An engine whose historic query pages {@code rows} by the body's start/size, whose runtime
     * query reports nothing suspended, and whose dead-letter lane holds {@code deadLetterTotal} jobs
     * fleet-wide, one each for the instances in {@code withDeadLetterJob}.
     */
    private EngineConfig engineWith(
            EngineConfig engine, List<ProcessInstanceRecord> rows, long deadLetterTotal, String... withDeadLetterJob) {
        when(registry.all()).thenReturn(List.of(engine));
        when(flowable.queryHistoricProcessInstances(eq(engine), any(), any())).thenAnswer(call -> {
            ProcessInstanceQuery body = call.getArgument(2);
            int start = body.start() != null ? body.start() : 0;
            int end = Math.min(rows.size(), start + body.size());
            return new ProcessInstancePage(rows.subList(Math.min(start, end), end), rows.size(), start, end - start);
        });
        when(flowable.queryRuntimeProcessInstances(eq(engine), any(), any())).thenReturn(ProcessInstancePage.empty());
        when(flowable.listJobs(eq(engine), any(), any(), any(), anyInt(), anyInt()))
                .thenReturn(JobPage.empty());
        when(flowable.listJobs(eq(engine), any(), eq(JobLaneKind.DEADLETTER), any(), anyInt(), anyInt()))
                .thenAnswer(call -> {
                    Map<String, String> filters = call.getArgument(3);
                    String id = filters.get("processInstanceId");
                    if (id == null) return new JobPage(List.of(), deadLetterTotal, 0, 1);
                    return List.of(withDeadLetterJob).contains(id)
                            ? new JobPage(List.of(deadLetterJob(id)), 1, 0, 1)
                            : JobPage.empty();
                });
        return engine;
    }

    private static Map<String, String> perRowFilters() {
        return argThat(filters -> filters != null && filters.containsKey("processInstanceId"));
    }

    private static Map<String, InstanceStatus> statusById(SearchResponse response) {
        return response.rows().stream()
                .collect(java.util.stream.Collectors.toMap(
                        ProcessInstanceRow::processInstanceId, ProcessInstanceRow::status));
    }

    /* ------------------------------ cases ------------------------------ */

    @Test
    void anEmptyDeadLetterQueueCostsOneCountCallAndNoPerRowCalls() {
        EngineConfig engine = engineWith(
                TestEngines.engine("engine-a", "http://localhost:1"), List.of(open("p1"), open("p2"), open("p3")), 0);

        SearchResponse response = service.search(request(50));

        assertThat(statusById(response))
                .isEqualTo(
                        Map.of("p1", InstanceStatus.ACTIVE, "p2", InstanceStatus.ACTIVE, "p3", InstanceStatus.ACTIVE));
        verify(flowable, times(1)).listJobs(eq(engine), any(), eq(JobLaneKind.DEADLETTER), eq(Map.of()), eq(0), eq(1));
        verify(flowable, never())
                .listJobs(eq(engine), any(), eq(JobLaneKind.DEADLETTER), perRowFilters(), anyInt(), anyInt());
    }

    @Test
    void aNonEmptyDeadLetterQueueKeepsThePerRowCallsAndTheFailedRow() {
        EngineConfig engine = engineWith(
                TestEngines.engine("engine-a", "http://localhost:1"),
                List.of(open("p1"), open("p2"), open("p3")),
                1,
                "p2");

        SearchResponse response = service.search(request(50));

        assertThat(statusById(response))
                .isEqualTo(
                        Map.of("p1", InstanceStatus.ACTIVE, "p2", InstanceStatus.FAILED, "p3", InstanceStatus.ACTIVE));
        verify(flowable, times(1)).listJobs(eq(engine), any(), eq(JobLaneKind.DEADLETTER), eq(Map.of()), eq(0), eq(1));
        verify(flowable, times(3))
                .listJobs(eq(engine), any(), eq(JobLaneKind.DEADLETTER), perRowFilters(), anyInt(), anyInt());
    }

    @Test
    void theCountCarriesTheEnginesTenantAndNothingElse() {
        EngineConfig engine = engineWith(
                TestEngines.engineInTenant("engine-a", "http://localhost:1", "acme"), List.of(open("p1")), 0);

        service.search(request(50));

        verify(flowable, times(1))
                .listJobs(eq(engine), any(), eq(JobLaneKind.DEADLETTER), eq(Map.of("tenantId", "acme")), eq(0), eq(1));
        verify(flowable, never())
                .listJobs(eq(engine), any(), eq(JobLaneKind.DEADLETTER), perRowFilters(), anyInt(), anyInt());
    }

    @Test
    void aPageWithoutOpenRowsIssuesNoDeadLetterCallAtAll() {
        EngineConfig engine =
                engineWith(TestEngines.engine("engine-a", "http://localhost:1"), List.of(ended("c1"), ended("c2")), 5);

        SearchResponse response = service.search(request(50));

        assertThat(statusById(response))
                .isEqualTo(Map.of("c1", InstanceStatus.COMPLETED, "c2", InstanceStatus.COMPLETED));
        verify(flowable, never()).listJobs(eq(engine), any(), eq(JobLaneKind.DEADLETTER), any(), anyInt(), anyInt());
    }

    @Test
    void theExhaustivePathCountsOncePerRunNotOncePerPage() {
        // Page size 2 over 3 open rows: the exhaustive loop reads two pages.
        EngineConfig engine = engineWith(
                TestEngines.engine("engine-a", "http://localhost:1"), List.of(open("p1"), open("p2"), open("p3")), 0);

        SearchResponse response = service.resolveAllMatching(request(2), 100);

        assertThat(statusById(response).keySet()).containsExactlyInAnyOrder("p1", "p2", "p3");
        verify(flowable, times(2)).queryHistoricProcessInstances(eq(engine), any(), any());
        verify(flowable, times(1)).listJobs(eq(engine), any(), eq(JobLaneKind.DEADLETTER), eq(Map.of()), eq(0), eq(1));
        verify(flowable, never())
                .listJobs(eq(engine), any(), eq(JobLaneKind.DEADLETTER), perRowFilters(), anyInt(), anyInt());
    }
}
