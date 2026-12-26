package io.inspector.aggregate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyMap;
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
import io.inspector.client.ProcessDefinitionPage;
import io.inspector.client.ProcessDefinitionRecord;
import io.inspector.client.ProcessInstancePage;
import io.inspector.client.ProcessInstanceRecord;
import io.inspector.client.TaskPage;
import io.inspector.client.TaskRecord;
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
import java.util.Optional;
import java.util.stream.Collectors;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Rung 2 (mocked engine client, #891): with a definition key filter the grid spends ONE bounded
 * task query per engine and shows the open user task on ACTIVE rows. Pins the calls and the
 * mapping; the sort on {@code processInstanceId} was read back on 6.3.1, 6.8.0 and 7.2.0.
 */
class SearchActiveActivityTest {

    private static final int CAP = 4;

    private final EngineRegistry registry = mock(EngineRegistry.class);
    private final ProcessApiClient flowable = mock(ProcessApiClient.class);
    private final SearchService service = new SearchService(
            registry,
            flowable,
            new InspectorProperties(4, 10, null, null, null, List.of()),
            mock(ProtectedInstanceRepository.class));
    private final EngineConfig engine = TestEngines.builder("engine-a", "http://localhost:1")
            .maxPageSize(CAP)
            .build();

    @BeforeEach
    void anEngineWithNoJobs() {
        when(registry.all()).thenReturn(List.of(engine));
        when(flowable.queryRuntimeProcessInstances(any(), any(), any())).thenReturn(ProcessInstancePage.empty());
        when(flowable.listJobs(any(), any(), any(), any(), anyInt(), anyInt())).thenReturn(JobPage.empty());
        ProcessDefinitionRecord definition =
                new ProcessDefinitionRecord("loan:1:d1", "loan", null, 1, false, null, null, null, null, null, null);
        when(flowable.listProcessDefinitionsByKey(any(), any(), any(), any(), anyInt(), anyInt()))
                .thenReturn(new ProcessDefinitionPage(List.of(definition), 1, 0, 1));
        tasks(0);
    }

    @AfterEach
    void stop() {
        service.shutdown();
    }

    /* ------------------------------ fixtures ------------------------------ */

    private static ProcessInstanceRecord instance(String id, String endTime) {
        return new ProcessInstanceRecord(
                id,
                null,
                null,
                "loan:1:d1",
                null,
                null,
                "2026-12-01T10:00:00Z",
                null,
                null,
                null,
                false,
                endTime,
                null,
                null,
                null,
                null,
                null,
                null);
    }

    private static TaskRecord task(String instanceId, String name, String assignee) {
        return new TaskRecord(
                "t-" + instanceId + name,
                name,
                null,
                "key-of-task",
                assignee,
                null,
                null,
                null,
                instanceId,
                "loan:1:d1",
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                false);
    }

    private void instances(ProcessInstanceRecord... rows) {
        when(flowable.queryHistoricProcessInstances(any(), any(), any()))
                .thenReturn(new ProcessInstancePage(List.of(rows), rows.length, 0, rows.length));
    }

    private void tasks(long total, TaskRecord... rows) {
        when(flowable.listRuntimeTasks(any(EngineConfig.class), any(), anyMap(), anyInt()))
                .thenReturn(new TaskPage(List.of(rows), total, 0, rows.length));
    }

    private static SearchRequest request(String definitionKey) {
        return new SearchRequest(
                List.of("engine-a"),
                List.of(InstanceStatus.ACTIVE, InstanceStatus.FAILED, InstanceStatus.COMPLETED),
                definitionKey,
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
                CAP);
    }

    private static Map<String, Optional<String>> activityById(SearchResponse response) {
        return response.rows().stream()
                .collect(Collectors.toMap(
                        ProcessInstanceRow::processInstanceId,
                        row -> Optional.ofNullable(row.currentActivityOrError())));
    }

    private void verifyTaskCalls(int count) {
        verify(flowable, times(count)).listRuntimeTasks(any(EngineConfig.class), any(), anyMap(), anyInt());
    }

    /* ------------------------------ cases ------------------------------ */

    @Test
    void aDefinitionFilterFillsActiveRowsFromOneBoundedTaskQuery() {
        instances(instance("p1", null), instance("p2", null), instance("p3", null), instance("c1", "2026-12-02"));
        tasks(
                4,
                task("p1", "Income verification", "kermit"),
                task("p2", "Check A", null),
                task("p2", "Check B", "gonzo"),
                task("elsewhere", "Other page", null));

        SearchResponse response = service.search(request("loan"));

        assertThat(activityById(response))
                .isEqualTo(Map.of(
                        "p1", Optional.of("Income verification (kermit)"),
                        "p2", Optional.of("Check A, Check B (gonzo)"),
                        "p3", Optional.empty(),
                        "c1", Optional.empty()));
        verifyTaskCalls(1);
        verify(flowable)
                .listRuntimeTasks(
                        eq(engine),
                        any(),
                        eq(Map.of("processDefinitionKey", "loan", "sort", "processInstanceId", "order", "asc")),
                        eq(CAP));
    }

    @Test
    void withoutADefinitionFilterNoTaskQueryIsSpent() {
        instances(instance("p1", null));

        SearchResponse response = service.search(request(null));

        assertThat(activityById(response)).isEqualTo(Map.of("p1", Optional.empty()));
        verifyTaskCalls(0);
    }

    @Test
    void aFailedRowKeepsItsErrorAndTheInstanceCutByTheCapStaysEmpty() {
        instances(instance("p1", null), instance("p2", null), instance("p3", null));
        when(flowable.listJobs(any(), any(), eq(JobLaneKind.DEADLETTER), any(), anyInt(), anyInt()))
                .thenAnswer(call -> {
                    Map<String, String> filters = call.getArgument(3);
                    String id = filters.get("processInstanceId");
                    return id == null || id.equals("p1")
                            ? new JobPage(List.of(deadLetterJob("p1")), 1, 0, 1)
                            : JobPage.empty();
                });
        // 5 tasks match, 4 were read: p3 may have a task that is not on this page.
        tasks(
                5,
                task("p1", "Review", null),
                task("p2", "Approve", null),
                task("p3", "Check A", null),
                task("p3", "Check B", null));

        SearchResponse response = service.search(request("loan"));

        assertThat(activityById(response))
                .isEqualTo(Map.of("p1", Optional.of("boom"), "p2", Optional.of("Approve"), "p3", Optional.empty()));
    }

    @Test
    void aFailedTaskQueryLeavesTheColumnEmptyAndTheEngineAnswered() {
        instances(instance("p1", null));
        when(flowable.listRuntimeTasks(any(EngineConfig.class), any(), anyMap(), anyInt()))
                .thenThrow(new IllegalStateException("tasks down"));

        SearchResponse response = service.search(request("loan"));

        assertThat(activityById(response)).isEqualTo(Map.of("p1", Optional.empty()));
        assertThat(response.perEngine().get("engine-a").ok()).isTrue();
        verifyTaskCalls(1);
    }

    @Test
    void aPageWithoutActiveRowsSpendsNoTaskQuery() {
        instances(instance("c1", "2026-12-02"));

        service.search(request("loan"));

        verifyTaskCalls(0);
    }

    @Test
    void bulkResolutionReadsNoTasks() {
        instances(instance("p1", null));

        service.resolveAllMatching(request("loan"), 100);

        verify(flowable, never()).listRuntimeTasks(any(EngineConfig.class), any(), anyMap(), anyInt());
    }

    private static JobRecord deadLetterJob(String instanceId) {
        return new JobRecord(
                "job-" + instanceId,
                instanceId,
                "loan:1:d1",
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
}
