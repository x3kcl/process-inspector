package io.inspector.api;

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
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import io.inspector.client.JobPage;
import io.inspector.client.JobRecord;
import io.inspector.client.ProcessApiClient;
import io.inspector.client.ProcessApiClient.JobLaneKind;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.registry.EngineRegistry;
import io.inspector.security.ReadScopeGate;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * #901 (P-32a): the jobs explorer narrows to one engine, pushes a due window and a definition id
 * down to the engine, and returns Retries and Definition on the row. Plain unit rung: the
 * controller over mocks, asserted on the JSON and on the recorded {@code listJobs} calls.
 */
class JobsExplorerFiltersTest {

    private final EngineRegistry registry = mock(EngineRegistry.class);
    private final ProcessApiClient flowable = mock(ProcessApiClient.class);
    private final ReadScopeGate gate = mock(ReadScopeGate.class);
    private final EngineConfig a = engine("a");
    private final EngineConfig b = engine("b");
    private MockMvc mvc;

    @BeforeEach
    void twoEnginesOneJobEach() {
        when(registry.all()).thenReturn(List.of(a, b));
        when(gate.readableEngineIds(any())).thenReturn(null); // enforcement off
        JobRecord job = new JobRecord(
                "j-1",
                "pi-1",
                "order:3:901",
                null,
                "task1",
                null,
                "boom",
                2,
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                null);
        when(flowable.listJobs(any(), any(), any(), anyMap(), anyInt(), anyInt()))
                .thenReturn(new JobPage(List.of(job), 1, 0, 1));
        mvc = MockMvcBuilders.standaloneSetup(new JobsExplorerController(registry, flowable, gate))
                .build();
    }

    @Test
    void rowCarriesRetriesAndProcessDefinitionId() throws Exception {
        mvc.perform(get("/api/jobs"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rows.length()").value(2))
                .andExpect(jsonPath("$.rows[0].retries").value(2))
                .andExpect(jsonPath("$.rows[0].processDefinitionId").value("order:3:901"));
    }

    @Test
    void engineIdNarrowsTheFanOutToThatEngine() throws Exception {
        mvc.perform(get("/api/jobs?lane=timer&engineId=b"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rows.length()").value(1))
                .andExpect(jsonPath("$.rows[0].engineId").value("b"));

        verify(flowable, never()).listJobs(eq(a), any(), any(), anyMap(), anyInt(), anyInt());
        verify(flowable, times(1)).listJobs(eq(b), any(), eq(JobLaneKind.TIMER), anyMap(), anyInt(), anyInt());
    }

    @Test
    void namedEngineOutsideTheReadScopeStaysSilentlyNarrowed() throws Exception {
        when(gate.readableEngineIds(any())).thenReturn(Set.of("a"));

        mvc.perform(get("/api/jobs?engineId=b"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rows.length()").value(0))
                .andExpect(jsonPath("$.cappedEngines.length()").value(0));

        verify(flowable, never()).listJobs(any(), any(), any(), anyMap(), anyInt(), anyInt());
    }

    @Test
    void dueWithinMinutesPushesDueBeforeDownInWholeSeconds() throws Exception {
        Instant before = Instant.now().truncatedTo(ChronoUnit.SECONDS);

        mvc.perform(get("/api/jobs?lane=timer&engineId=a&dueWithinMinutes=60")).andExpect(status().isOk());

        Instant after = Instant.now();
        String dueBefore = filtersSentTo(a).get("dueBefore");
        assertThat(dueBefore).matches("\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z"); // no fraction: 6.8 answers 400
        assertThat(Instant.parse(dueBefore))
                .isBetween(before.plus(60, ChronoUnit.MINUTES), after.plus(60, ChronoUnit.MINUTES));
    }

    @Test
    void definitionIdPushesProcessDefinitionIdDown() throws Exception {
        mvc.perform(get("/api/jobs?engineId=a&definitionId=order:3:901")).andExpect(status().isOk());

        assertThat(filtersSentTo(a))
                .containsExactly(
                        Map.entry("processDefinitionId", "order:3:901"),
                        Map.entry("sort", "dueDate"),
                        Map.entry("order", "asc"));
    }

    @Test
    void noNewParamsSendsNoFilterAndReadsEveryEngineOnce() throws Exception {
        mvc.perform(get("/api/jobs")).andExpect(status().isOk());

        // No filter, only the order of the list (#980).
        assertThat(filtersSentTo(a)).containsExactly(Map.entry("sort", "dueDate"), Map.entry("order", "asc"));
        assertThat(filtersSentTo(b)).containsExactly(Map.entry("sort", "dueDate"), Map.entry("order", "asc"));
    }

    /** The filter map of the single {@code listJobs} call for that engine. */
    @SuppressWarnings("unchecked")
    private Map<String, String> filtersSentTo(EngineConfig engine) {
        ArgumentCaptor<Map<String, String>> filters = ArgumentCaptor.forClass(Map.class);
        verify(flowable, times(1)).listJobs(eq(engine), any(), any(), filters.capture(), anyInt(), anyInt());
        return filters.getValue();
    }

    private static EngineConfig engine(String id) {
        EngineConfig engine = mock(EngineConfig.class);
        when(engine.id()).thenReturn(id);
        return engine;
    }
}
