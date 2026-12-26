package io.inspector.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import io.inspector.client.JobPage;
import io.inspector.client.JobRecord;
import io.inspector.client.ProcessApiClient;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.registry.EngineRegistry;
import io.inspector.security.ReadScopeGate;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * #979: the has-exception and element filters go to the engine. An engine that ignores a filter
 * (6.3.1 drops {@code elementId}; the history lane of every version drops element, definition and
 * due window) answers rows that contradict it: those rows are not shown and the engine is named.
 */
class JobsExplorerExceptionElementTest {

    private final EngineRegistry registry = mock(EngineRegistry.class);
    private final ProcessApiClient flowable = mock(ProcessApiClient.class);
    private final ReadScopeGate gate = mock(ReadScopeGate.class);
    private final EngineConfig modern = engine("modern");
    private final EngineConfig legacy = engine("legacy");
    private MockMvc mvc;

    @BeforeEach
    void engines() {
        when(registry.all()).thenReturn(List.of(modern, legacy));
        when(gate.readableEngineIds(any())).thenReturn(null); // enforcement off
        answer(modern, 1, job("j-1", "chargeCard", "order:3:901", "2026-12-26T11:00:00Z"));
        answer(legacy, 40, job("j-2", null, "order:3:901", "2026-12-26T11:00:00Z"));
        mvc = MockMvcBuilders.standaloneSetup(new JobsExplorerController(registry, flowable, gate))
                .build();
    }

    @Test
    void withExceptionAndElementIdArePushedDownToTheEngine() throws Exception {
        mvc.perform(get("/api/jobs?withException=true&elementId= chargeCard ")).andExpect(status().isOk());

        assertThat(filtersSentTo(modern))
                .containsEntry("withException", "true")
                .containsEntry("elementId", "chargeCard");
    }

    @Test
    void withExceptionFalseAndABlankElementSendNoFilter() throws Exception {
        mvc.perform(get("/api/jobs?withException=false&elementId="))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.filterIgnoredEngines.length()").value(0))
                .andExpect(jsonPath("$.rows.length()").value(2));

        assertThat(filtersSentTo(modern)).doesNotContainKeys("withException", "elementId");
    }

    @Test
    void anEngineThatIgnoresTheElementFilterIsNamedAndItsRowsAreNotShown() throws Exception {
        mvc.perform(get("/api/jobs?elementId=chargeCard"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.filterIgnoredEngines.length()").value(1))
                .andExpect(jsonPath("$.filterIgnoredEngines[0]").value("legacy"))
                // Not "capped": its total counts jobs the filter did not select.
                .andExpect(jsonPath("$.cappedEngines.length()").value(0))
                .andExpect(jsonPath("$.rows.length()").value(1))
                .andExpect(jsonPath("$.rows[0].jobId").value("j-1"));
    }

    @Test
    void theHistoryLaneIsNamedWhenItIgnoresADefinitionOrADueWindow() throws Exception {
        JobRecord history = job("h-1", null, null, null);
        answer(modern, 1, history);
        answer(legacy, 1, history);

        mvc.perform(get("/api/jobs?lane=history&engineId=modern&definitionId=order:3:901"))
                .andExpect(jsonPath("$.filterIgnoredEngines[0]").value("modern"))
                .andExpect(jsonPath("$.rows.length()").value(0));
        mvc.perform(get("/api/jobs?lane=history&engineId=legacy&dueWithinMinutes=60"))
                .andExpect(jsonPath("$.filterIgnoredEngines[0]").value("legacy"))
                .andExpect(jsonPath("$.rows.length()").value(0));
    }

    private void answer(EngineConfig engine, long total, JobRecord job) {
        when(flowable.listJobs(eq(engine), any(), any(), anyMap(), anyInt(), anyInt()))
                .thenReturn(new JobPage(List.of(job), total, 0, 1));
    }

    private static JobRecord job(String id, String elementId, String definitionId, String dueDate) {
        return new JobRecord(
                id,
                "pi-1",
                definitionId,
                null,
                elementId,
                null,
                "boom",
                2,
                null,
                dueDate,
                null,
                null,
                null,
                null,
                null,
                null);
    }

    @SuppressWarnings("unchecked")
    private Map<String, String> filtersSentTo(EngineConfig engine) {
        ArgumentCaptor<Map<String, String>> filters = ArgumentCaptor.forClass(Map.class);
        verify(flowable).listJobs(eq(engine), any(), any(), filters.capture(), anyInt(), anyInt());
        return filters.getValue();
    }

    private static EngineConfig engine(String id) {
        EngineConfig engine = mock(EngineConfig.class);
        when(engine.id()).thenReturn(id);
        return engine;
    }
}
