package io.inspector.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.inspector.client.JobPage;
import io.inspector.client.JobRecord;
import io.inspector.client.ProcessApiClient;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.registry.EngineRegistry;
import io.inspector.security.ReadScopeGate;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.StreamSupport;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.client.ResourceAccessException;

/**
 * #980: pages across engines, by due date, with one position per engine. The engines are lists that
 * answer {@code start}/{@code size} windows; what a real engine sorts and pages is
 * {@code JobsExplorerPagingIT}.
 */
class JobsExplorerPagingTest {

    private static final ObjectMapper JSON = new ObjectMapper();

    private final EngineRegistry registry = mock(EngineRegistry.class);
    private final ProcessApiClient flowable = mock(ProcessApiClient.class);
    private final ReadScopeGate gate = mock(ReadScopeGate.class);
    private final EngineConfig a = engine("a");
    private final EngineConfig b = engine("b");
    private final List<Map<String, String>> sent = new ArrayList<>();
    private MockMvc mvc;

    @BeforeEach
    void twoEngines() {
        when(registry.all()).thenReturn(List.of(a, b));
        when(gate.readableEngineIds(any())).thenReturn(null); // enforcement off
        mvc = MockMvcBuilders.standaloneSetup(new JobsExplorerController(registry, flowable, gate))
                .setControllerAdvice(new ActionExceptionHandler())
                .build();
    }

    @Test
    void theEngineSortsByDueDateAndTheHistoryLaneWhichHasNoneById() throws Exception {
        holds(a, due("a1", 1));
        holds(b);

        page("/api/jobs?lane=timer&engineId=a");
        page("/api/jobs?lane=history&engineId=a");

        assertThat(sent).containsExactly(sort("dueDate"), sort("id"));
    }

    @Test
    void pagesMergeTheEnginesByDueDateAndReturnEveryJobOnce() throws Exception {
        holds(a, due("a1", 1), due("a3", 3), due("a5", 5), due("a7", 7));
        holds(b, due("b2", 2), due("b4", 4), due("b6", 6), due("b8", 8));

        JsonNode first = page("/api/jobs?lane=timer&size=3");
        assertThat(jobIds(first)).containsExactly("a1", "b2", "a3");
        assertThat(positions(first)).containsExactly("a 2/4", "b 1/4");
        assertThat(texts(first.get("cappedEngines"))).containsExactly("a", "b");

        JsonNode second = page(
                "/api/jobs?lane=timer&size=3&cursor=" + first.path("nextCursor").asText());
        assertThat(jobIds(second)).containsExactly("b4", "a5", "b6");
        assertThat(positions(second)).containsExactly("a 3/4", "b 3/4");

        JsonNode last = page("/api/jobs?lane=timer&size=3&cursor="
                + second.path("nextCursor").asText());
        assertThat(jobIds(last)).containsExactly("a7", "b8");
        assertThat(positions(last)).containsExactly("a 4/4", "b 4/4");
        assertThat(texts(last.get("cappedEngines"))).isEmpty();
        assertThat(last.path("nextCursor").isTextual()).isFalse();
    }

    @Test
    void jobsWithoutADueDateNeverHoldBackOrReorderDatedJobs() throws Exception {
        // Where the engine puts a missing due date depends on its database: first here, last there.
        holds(a, due("a-none-1", null), due("a-none-2", null), due("a3", 3));
        holds(b, due("b1", 1), due("b4", 4), due("b-none", null));

        List<String> all = everyPage("/api/jobs?lane=executable&size=2");

        assertThat(all).containsExactlyInAnyOrder("a-none-1", "a-none-2", "a3", "b1", "b4", "b-none");
        assertThat(all.stream().filter(id -> !id.contains("none"))).containsExactly("b1", "a3", "b4");
    }

    @Test
    void theAgeFilterSkipsJobsButThePositionCountsThem() throws Exception {
        holds(
                a,
                created("new-1", 1, "2999-01-01T00:00:00Z"),
                created("old", 2, "2020-01-01T00:00:00Z"),
                created("new-2", 3, "2999-01-01T00:00:00Z"));
        holds(b);

        JsonNode first = page("/api/jobs?olderThanMinutes=60&size=2");

        assertThat(jobIds(first)).containsExactly("old");
        assertThat(positions(first)).containsExactly("a 2/3", "b 0/0");
        assertThat(everyPage("/api/jobs?olderThanMinutes=60&size=2")).containsExactly("old");
    }

    @Test
    void anEngineThatFailsKeepsItsPositionAndIsReadAgainOnTheNextPage() throws Exception {
        holds(a, due("a1", 1), due("a2", 2), due("a5", 5), due("a6", 6));
        holds(b, due("b3", 3), due("b4", 4));
        JsonNode first = page("/api/jobs?size=3");
        assertThat(jobIds(first)).containsExactly("a1", "a2", "b3");

        when(flowable.listJobs(eq(b), any(), any(), anyMap(), anyInt(), anyInt()))
                .thenThrow(new ResourceAccessException("down"));
        JsonNode second =
                page("/api/jobs?size=1&cursor=" + first.path("nextCursor").asText());
        assertThat(jobIds(second)).containsExactly("a5");
        assertThat(texts(second.get("cappedEngines"))).containsExactly("a", "b");
        assertThat(positions(second)).containsExactly("a 3/4");

        holds(b, due("b3", 3), due("b4", 4));
        JsonNode third =
                page("/api/jobs?size=3&cursor=" + second.path("nextCursor").asText());
        assertThat(jobIds(third)).containsExactly("b4", "a6");
    }

    @Test
    void anEngineThatOnlyFailsOffersNoFurtherPage() throws Exception {
        holds(a, due("a1", 1));
        when(flowable.listJobs(eq(b), any(), any(), anyMap(), anyInt(), anyInt()))
                .thenThrow(new ResourceAccessException("down"));

        JsonNode only = page("/api/jobs");

        assertThat(texts(only.get("cappedEngines"))).containsExactly("b");
        assertThat(positions(only)).containsExactly("a 1/1");
        assertThat(only.path("nextCursor").isTextual()).isFalse();
    }

    @Test
    void theDepthCapEndsAnEngineAndTheOthersGoOn() throws Exception {
        when(a.deepPagingMaxDepthOrDefault()).thenReturn(2);
        holds(a, due("a1", 1), due("a2", 2), due("a3", 3));
        holds(b, due("b4", 4), due("b5", 5), due("b6", 6));

        List<String> all = new ArrayList<>();
        JsonNode page = page("/api/jobs?size=2");
        all.addAll(jobIds(page));
        for (int i = 0; i < 5 && page.path("nextCursor").isTextual(); i++) {
            page = page("/api/jobs?size=2&cursor=" + page.path("nextCursor").asText());
            all.addAll(jobIds(page));
        }

        assertThat(all).containsExactly("a1", "a2", "b4", "b5", "b6");
        assertThat(texts(page.get("cappedEngines"))).containsExactly("a");
        assertThat(positions(page)).containsExactly("a 2/3", "b 3/3");
        assertThat(page.path("nextCursor").isTextual()).isFalse();
    }

    @Test
    void aCursorOfAnotherListIsRefusedBeforeAnyEngineIsRead() throws Exception {
        holds(a, due("a1", 1), due("a2", 2));
        holds(b);
        String cursor = page("/api/jobs?lane=timer&size=1").path("nextCursor").asText();
        clearInvocations(flowable);

        for (String other : List.of(
                "lane=deadletter",
                "lane=timer&engineId=a",
                "lane=timer&elementId=x",
                "lane=timer&withException=true",
                "lane=timer&definitionId=d",
                "lane=timer&dueWithinMinutes=5",
                "lane=timer&olderThanMinutes=5")) {
            assertThat(send("/api/jobs?" + other + "&cursor=" + cursor).getStatus())
                    .as(other)
                    .isEqualTo(400);
        }
        assertThat(send("/api/jobs?lane=timer&cursor=garbage").getStatus()).isEqualTo(400);
        verifyNoInteractions(flowable);
    }

    @Test
    void aCraftedPositionBeyondTheDepthCapIsRefusedBeforeAnyEngineIsRead() throws Exception {
        holds(a, due("a1", 1), due("a2", 2));
        holds(b);
        String cursor = page("/api/jobs?size=1").path("nextCursor").asText();
        String json = new String(Base64.getUrlDecoder().decode(cursor), StandardCharsets.UTF_8);
        String crafted = Base64.getUrlEncoder()
                .withoutPadding()
                .encodeToString(json.replace("\"a\":1", "\"a\":5001").getBytes(StandardCharsets.UTF_8));
        assertThat(crafted).isNotEqualTo(cursor);
        clearInvocations(flowable);

        assertThat(send("/api/jobs?size=1&cursor=" + crafted).getStatus()).isEqualTo(400);
        verifyNoInteractions(flowable);
    }

    /* ---------------------------------------------------------------------------------------- */

    private List<String> everyPage(String url) throws Exception {
        JsonNode page = page(url);
        List<String> all = new ArrayList<>(jobIds(page));
        for (int i = 0; i < 20 && page.path("nextCursor").isTextual(); i++) {
            page = page(url + "&cursor=" + page.path("nextCursor").asText());
            all.addAll(jobIds(page));
        }
        assertThat(page.path("nextCursor").isTextual()).as("the pages end").isFalse();
        return all;
    }

    private JsonNode page(String url) throws Exception {
        MockHttpServletResponse response = send(url);
        assertThat(response.getStatus()).as(url).isEqualTo(200);
        return JSON.readTree(response.getContentAsString());
    }

    private MockHttpServletResponse send(String url) throws Exception {
        MockHttpServletRequestBuilder request = get(url);
        return mvc.perform(request).andReturn().getResponse();
    }

    private static List<String> jobIds(JsonNode page) {
        return StreamSupport.stream(page.get("rows").spliterator(), false)
                .map(row -> row.get("jobId").asText())
                .toList();
    }

    /** One text per engine: id, jobs read so far, jobs on the engine. */
    private static List<String> positions(JsonNode page) {
        return StreamSupport.stream(page.path("positions").spliterator(), false)
                .map(p -> p.path("engineId").asText() + " " + p.path("read") + "/" + p.path("total"))
                .toList();
    }

    private static List<String> texts(JsonNode array) {
        return StreamSupport.stream(array.spliterator(), false)
                .map(JsonNode::asText)
                .toList();
    }

    private static Map<String, String> sort(String by) {
        Map<String, String> filters = new LinkedHashMap<>();
        filters.put("sort", by);
        filters.put("order", "asc");
        return filters;
    }

    /** The engine answers windows of these jobs, in this order. */
    private void holds(EngineConfig engine, JobRecord... jobs) {
        // doAnswer order matters after thenThrow: re-stub without calling the throwing stub.
        org.mockito.Mockito.doAnswer(call -> {
                    sent.add(call.getArgument(3));
                    int start = call.getArgument(4);
                    int size = call.getArgument(5);
                    List<JobRecord> all = List.of(jobs);
                    int from = Math.min(start, all.size());
                    List<JobRecord> window = all.subList(from, Math.min(from + size, all.size()));
                    return new JobPage(window, all.size(), start, window.size());
                })
                .when(flowable)
                .listJobs(eq(engine), any(), any(), anyMap(), anyInt(), anyInt());
    }

    private static JobRecord due(String id, Integer hour) {
        return job(id, hour == null ? null : "2026-12-27T0" + hour + ":00:00.000Z", null);
    }

    private static JobRecord created(String id, int hour, String createTime) {
        return job(id, "2026-12-27T0" + hour + ":00:00.000Z", createTime);
    }

    private static JobRecord job(String id, String dueDate, String createTime) {
        return new JobRecord(
                id, "pi-1", "d:1:1", null, "e", null, null, 3, createTime, dueDate, null, null, null, null, null, null);
    }

    private static EngineConfig engine(String id) {
        EngineConfig engine = mock(EngineConfig.class);
        when(engine.id()).thenReturn(id);
        when(engine.deepPagingMaxDepthOrDefault()).thenReturn(5000);
        return engine;
    }
}
