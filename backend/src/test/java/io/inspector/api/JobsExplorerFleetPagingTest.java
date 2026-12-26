package io.inspector.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.inspector.aggregate.PagingCursor;
import io.inspector.client.JobPage;
import io.inspector.client.JobRecord;
import io.inspector.client.ProcessApiClient;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.registry.EngineRegistry;
import io.inspector.security.ReadScopeGate;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * #980: the Jobs list reads every registered engine (up to 20, R-NFR-01), more than the 10 of a
 * search, and its cursor holds a position for each. The server must accept the cursor it gave out.
 */
class JobsExplorerFleetPagingTest {

    private static final ObjectMapper JSON = new ObjectMapper();

    private final EngineRegistry registry = mock(EngineRegistry.class);
    private final ProcessApiClient flowable = mock(ProcessApiClient.class);
    private final ReadScopeGate gate = mock(ReadScopeGate.class);
    private final MockMvc mvc = MockMvcBuilders.standaloneSetup(new JobsExplorerController(registry, flowable, gate))
            .setControllerAdvice(new ActionExceptionHandler())
            .build();

    @ParameterizedTest
    @ValueSource(ints = {10, 11, 20})
    void aFleetIsPagedToTheEndAndEveryJobComesOnce(int engines) throws Exception {
        fleetOf(engines);

        List<String> all = new ArrayList<>();
        String cursor = "";
        for (int pages = 0; cursor != null && pages < 20; pages++) {
            MockHttpServletResponse response = send(cursor);
            assertThat(response.getStatus())
                    .as("page %d: %s", pages + 1, response.getContentAsString())
                    .isEqualTo(200);
            JsonNode page = JSON.readTree(response.getContentAsString());
            page.get("rows").forEach(row -> all.add(row.get("jobId").asText()));
            cursor = page.path("nextCursor").textValue();
        }

        assertThat(cursor).as("the pages end").isNull();
        assertThat(all)
                .containsExactlyInAnyOrderElementsOf(IntStream.range(0, engines)
                        .boxed()
                        .flatMap(i -> List.of("e" + i + "-1", "e" + i + "-2").stream())
                        .toList());
    }

    @Test
    void aCursorWithMorePositionsThanAFleetCanHaveIsRefusedBeforeAnyEngineIsRead() throws Exception {
        fleetOf(2);
        String cursor =
                JSON.readTree(send("").getContentAsString()).path("nextCursor").asText();
        ObjectNode crafted = (ObjectNode) JSON.readTree(Base64.getUrlDecoder().decode(cursor));
        ObjectNode offsets = crafted.putObject("offsets");
        IntStream.range(0, 21).forEach(i -> offsets.put("e" + i, 1));
        clearInvocations(flowable);

        MockHttpServletResponse response =
                send(Base64.getUrlEncoder().withoutPadding().encodeToString(JSON.writeValueAsBytes(crafted)));

        assertThat(response.getStatus()).isEqualTo(400);
        assertThat(response.getContentAsString()).contains("too many engines");
        verifyNoInteractions(flowable);
    }

    @Test
    void aSearchCursorStillNamesAtMostTenEngines() {
        assertThatCode(() -> validateAsSearch(10)).doesNotThrowAnyException();
        assertThatThrownBy(() -> validateAsSearch(11))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("too many engines");
    }

    private static void validateAsSearch(int engines) {
        Map<String, Integer> offsets =
                IntStream.range(0, engines).boxed().collect(Collectors.toMap(i -> "e" + i, i -> 1));
        new PagingCursor(PagingCursor.VERSION, 0, "HASH", "startTime", "desc", offsets, null, List.of())
                .validateInbound("HASH", "startTime", Map.of(), 1, 0);
    }

    private MockHttpServletResponse send(String cursor) throws Exception {
        return mvc.perform(get("/api/jobs?lane=timer&size=3" + (cursor.isEmpty() ? "" : "&cursor=" + cursor)))
                .andReturn()
                .getResponse();
    }

    /** Engines e0, e1, … with two timer jobs each. */
    private void fleetOf(int engines) {
        List<EngineConfig> fleet =
                IntStream.range(0, engines).mapToObj(i -> engine("e" + i)).toList();
        when(registry.all()).thenReturn(fleet);
        when(gate.readableEngineIds(any())).thenReturn(null); // enforcement off
        when(flowable.listJobs(any(), any(), any(), anyMap(), anyInt(), anyInt()))
                .thenAnswer(call -> {
                    String id = call.<EngineConfig>getArgument(0).id();
                    List<JobRecord> jobs = List.of(job(id + "-1", 1), job(id + "-2", 2));
                    int from = Math.min(call.getArgument(4), jobs.size());
                    int to = Math.min(from + call.<Integer>getArgument(5), jobs.size());
                    return new JobPage(jobs.subList(from, to), jobs.size(), from, to - from);
                });
    }

    private static JobRecord job(String id, int hour) {
        String due = "2026-12-27T0" + hour + ":00:00.000Z";
        return new JobRecord(
                id, "pi-1", "d:1:1", null, "e", null, null, 3, null, due, null, null, null, null, null, null);
    }

    private static EngineConfig engine(String id) {
        EngineConfig engine = mock(EngineConfig.class);
        when(engine.id()).thenReturn(id);
        when(engine.deepPagingMaxDepthOrDefault()).thenReturn(5000);
        return engine;
    }
}
