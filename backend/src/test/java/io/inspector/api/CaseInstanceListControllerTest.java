package io.inspector.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.inspector.client.CaseDefinitionRecord;
import io.inspector.client.CaseInstancePage;
import io.inspector.client.CaseInstanceRecord;
import io.inspector.client.CmmnApiClient;
import io.inspector.cmmn.CaseInstanceListService;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.registry.EngineCapabilities;
import io.inspector.registry.EngineHealth;
import io.inspector.registry.EngineRegistry;
import io.inspector.security.ReadScopeGate;
import io.inspector.support.TestEngines;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.ResourceAccessException;

/**
 * #991: case instances across engines. The engines here are lists that answer {@code start}/{@code
 * size} windows and apply no filter, which is also how an engine that ignores a parameter behaves.
 * What real engines honour is {@code CaseInstanceListIT}.
 */
class CaseInstanceListControllerTest {

    private static final ObjectMapper JSON = new ObjectMapper();

    private final EngineRegistry registry = mock(EngineRegistry.class);
    private final CmmnApiClient flowable = mock(CmmnApiClient.class);
    private final ReadScopeGate gate = mock(ReadScopeGate.class);
    private final EngineConfig a = TestEngines.engine("a", "http://a");
    private final EngineConfig b = TestEngines.engine("b", "http://b");
    private MockMvc mvc;

    @BeforeEach
    void twoEngines() {
        when(registry.all()).thenReturn(List.of(a, b));
        when(gate.readableEngineIds(any())).thenReturn(null); // enforcement off
        capable("a", true);
        capable("b", true);
        when(flowable.getCmmnCaseDefinition(any(), any(), anyString())).thenAnswer(call -> {
            String[] keyAndVersion = call.getArgument(2, String.class).split("-");
            return new CaseDefinitionRecord(
                    call.getArgument(2),
                    keyAndVersion[0],
                    null,
                    Integer.valueOf(keyAndVersion[1]),
                    null,
                    null,
                    null,
                    null,
                    null,
                    null,
                    null);
        });
        holds(a);
        holds(b);
        mvc = MockMvcBuilders.standaloneSetup(
                        new CaseInstanceListController(new CaseInstanceListService(registry, flowable), gate))
                .setControllerAdvice(new ActionExceptionHandler())
                .build();
    }

    @Test
    void aRowCarriesIdBusinessKeyStateStartEngineAndTheResolvedDefinition() throws Exception {
        holds(a, running("a1", "claim-2", "ORDER 1", 9));

        JsonNode row = page("/api/cases").path("rows").path(0);

        assertThat(row).isEqualTo(JSON.readTree("""
                        {"engineId":"a","caseInstanceId":"a1","businessKey":"ORDER 1","state":"ACTIVE",
                         "startTime":"2026-12-09T00:00:00Z","endTime":null,"caseDefinitionId":"claim-2",
                         "caseDefinitionKey":"claim","caseDefinitionVersion":2}"""));
    }

    @Test
    void theFiltersGoToTheEngineTrimmedAndBlankOnesDoNot() throws Exception {
        page("/api/cases?state=ended&caseDefinitionKey= claim &businessKey=ORDER 1&engineId=a&size=7");
        page("/api/cases?caseDefinitionKey=&businessKey= &caseDefinitionId=claim-2&engineId=b");

        verify(flowable)
                .listCaseInstances(
                        eq(a),
                        any(),
                        eq(true),
                        eq(Map.of("caseDefinitionKey", "claim", "businessKey", "ORDER 1")),
                        eq(0),
                        eq(7));
        verify(flowable)
                .listCaseInstances(eq(b), any(), eq(false), eq(Map.of("caseDefinitionId", "claim-2")), eq(0), eq(20));
    }

    @Test
    void aTenantPinnedEngineIsAskedForItsTenantOnly() throws Exception {
        EngineConfig pinned = TestEngines.engineInTenant("a", "http://a", "acme");
        when(registry.all()).thenReturn(List.of(pinned));
        holds(pinned);

        page("/api/cases");

        verify(flowable).listCaseInstances(eq(pinned), any(), eq(false), eq(Map.of("tenantId", "acme")), eq(0), eq(20));
    }

    @Test
    void theWindowNeverExceedsFiftyCasesOrTheEnginesOwnPageCap() throws Exception {
        EngineConfig small =
                TestEngines.builder("b", "http://b").maxPageSize(10).build();
        when(registry.all()).thenReturn(List.of(a, small));
        holds(small);

        page("/api/cases?size=500");

        verify(flowable).listCaseInstances(eq(a), any(), anyBoolean(), anyMap(), eq(0), eq(50));
        verify(flowable).listCaseInstances(eq(small), any(), anyBoolean(), anyMap(), eq(0), eq(10));
    }

    @Test
    void anUnknownStateIsRefusedBeforeAnyEngineCall() throws Exception {
        MockHttpServletResponse response =
                mvc.perform(get("/api/cases?state=suspended")).andReturn().getResponse();

        assertThat(response.getStatus()).isEqualTo(HttpStatus.BAD_REQUEST.value());
        verify(flowable, never()).listCaseInstances(any(), any(), anyBoolean(), anyMap(), anyInt(), anyInt());
    }

    @Test
    void pagesMergeTheEnginesNewestFirstAndReturnEveryCaseOnce() throws Exception {
        holds(a, running("a8", 8), running("a6", 6), running("a4", 4), running("a2", 2));
        holds(b, running("b7", 7), running("b5", 5), running("b3", 3), running("b1", 1));

        JsonNode first = page("/api/cases?size=3");
        assertThat(ids(first)).containsExactly("a8", "b7", "a6");
        assertThat(engines(first)).containsExactly("a READ 2/4", "b READ 1/4");

        JsonNode second = page(next("/api/cases?size=3", first));
        assertThat(ids(second)).containsExactly("b5", "a4", "b3");

        JsonNode last = page(next("/api/cases?size=3", second));
        assertThat(ids(last)).containsExactly("a2", "b1");
        assertThat(engines(last)).containsExactly("a READ 4/4", "b READ 4/4");
        assertThat(last.path("nextCursor").isNull()).isTrue();
    }

    @Test
    void aSmallEngineWindowStopsTheMergeInsteadOfHidingNewerCases() throws Exception {
        EngineConfig small = TestEngines.builder("a", "http://a").maxPageSize(1).build();
        when(registry.all()).thenReturn(List.of(small, b));
        holds(small, running("a8", 8), running("a7", 7));
        holds(b, running("b5", 5));

        JsonNode first = page("/api/cases?size=3");

        // a7 is not known yet, so b5 must not be shown as the second newest.
        assertThat(ids(first)).containsExactly("a8");
        assertThat(ids(page(next("/api/cases?size=3", first)))).containsExactly("a7", "b5");
    }

    @Test
    void aCursorOfAnotherListIsRefused() throws Exception {
        holds(a, running("a2", 2), running("a1", 1));
        String cursor = page("/api/cases?size=1").path("nextCursor").asText();

        MockHttpServletResponse response = mvc.perform(url("/api/cases?size=1&state=ended&cursor=" + cursor))
                .andReturn()
                .getResponse();

        assertThat(response.getStatus()).isEqualTo(HttpStatus.BAD_REQUEST.value());
        assertThat(response.getContentAsString()).contains("cursor-does-not-match");
    }

    @Test
    void anEngineStopsAtItsDepthCap() throws Exception {
        EngineConfig shallow =
                TestEngines.builder("a", "http://a").deepPagingMaxDepth(2).build();
        when(registry.all()).thenReturn(List.of(shallow));
        holds(shallow, running("a3", 3), running("a2", 2), running("a1", 1));

        JsonNode page = page("/api/cases?size=3");

        assertThat(ids(page)).containsExactly("a3", "a2");
        assertThat(engines(page)).containsExactly("a READ 2/3");
        assertThat(page.path("nextCursor").isNull()).isTrue();
    }

    @Test
    void anEngineThatFailsIsNamedWithItsErrorAndReadAgainFromItsPosition() throws Exception {
        holds(a, running("a4", 4), running("a3", 3), running("a2", 2));
        holds(b, running("b1", 1));
        JsonNode first = page("/api/cases?size=2");
        assertThat(ids(first)).containsExactly("a4", "a3");

        when(flowable.listCaseInstances(eq(a), any(), anyBoolean(), anyMap(), anyInt(), anyInt()))
                .thenThrow(new ResourceAccessException("connect timed out"));
        JsonNode second = page(next("/api/cases?size=2", first));
        assertThat(ids(second)).containsExactly("b1");
        assertThat(engines(second)).containsExactly("a FAILED 0/0 connect timed out", "b READ 1/1");
        assertThat(second.path("nextCursor").isTextual()).isFalse();
    }

    @Test
    void anEngineWithoutCmmnIsNamedAndNeverCountedAsEmpty() throws Exception {
        capable("a", false); // 6.3.1: the list route answers, but wrongly
        when(flowable.listCaseInstances(eq(b), any(), anyBoolean(), anyMap(), anyInt(), anyInt()))
                .thenThrow(HttpClientErrorException.create(
                        HttpStatus.NOT_FOUND, "Not Found", HttpHeaders.EMPTY, new byte[0], null));

        assertThat(engines(page("/api/cases"))).containsExactly("a NO_CMMN 0/0", "b NO_CMMN 0/0");
        verify(flowable, never()).listCaseInstances(eq(a), any(), anyBoolean(), anyMap(), anyInt(), anyInt());
    }

    @Test
    void anEngineThatNeverAnsweredAProbeIsNotReadAndNotCalled() throws Exception {
        when(registry.healthOf("a")).thenReturn(null);

        JsonNode answer = page("/api/cases?engineId=a").path("engines").path(0);

        assertThat(answer.path("outcome").asText()).isEqualTo("FAILED");
        assertThat(answer.path("error").asText()).contains("health probe");
        verify(flowable, never()).listCaseInstances(eq(a), any(), anyBoolean(), anyMap(), anyInt(), anyInt());
    }

    @Test
    void anEngineWhoseRowsContradictAFilterIsNamedAndItsRowsAreNotShown() throws Exception {
        holds(a, running("a1", "claim-1", "ORDER 1", 1));
        holds(b, running("b1", "audit-1", "ORDER 2", 1));

        for (String filter : List.of("caseDefinitionKey=claim", "caseDefinitionId=claim-1", "businessKey=ORDER 1")) {
            JsonNode page = page("/api/cases?" + filter);
            assertThat(ids(page)).as(filter).containsExactly("a1");
            assertThat(engines(page)).as(filter).containsExactly("a READ 1/1", "b FILTER_IGNORED 0/0");
        }
    }

    @Test
    void aRunningCaseInTheEndedListAndAForeignTenantContradictTheFilterToo() throws Exception {
        holds(a, running("a1", 1));
        assertThat(engines(page("/api/cases?state=ended&engineId=a"))).containsExactly("a FILTER_IGNORED 0/0");

        EngineConfig pinned = TestEngines.engineInTenant("a", "http://a", "acme");
        when(registry.all()).thenReturn(List.of(pinned));
        holds(pinned, running("a1", 1));
        assertThat(engines(page("/api/cases"))).containsExactly("a FILTER_IGNORED 0/0");
    }

    @Test
    void anUnreadableDefinitionFailsTheEngineOnlyWhenTheKeyFilterDependsOnIt() throws Exception {
        holds(a, running("a1", "claim-1", null, 1));
        doThrow(new ResourceAccessException("definition read timed out"))
                .when(flowable)
                .getCmmnCaseDefinition(any(), any(), anyString());

        assertThat(engines(page("/api/cases?engineId=a&caseDefinitionKey=claim")))
                .containsExactly("a FAILED 0/0 definition read timed out");

        JsonNode unfiltered = page("/api/cases?engineId=a");
        assertThat(engines(unfiltered)).containsExactly("a READ 1/1");
        assertThat(unfiltered.path("rows").path(0).path("caseDefinitionKey").isNull())
                .isTrue();
    }

    @Test
    void eachDefinitionIsReadOncePerPageNotOncePerCase() throws Exception {
        holds(a, running("a3", "claim-1", null, 3), running("a2", "claim-1", null, 2), running("a1", 1));

        page("/api/cases?engineId=a");

        verify(flowable).getCmmnCaseDefinition(eq(a), any(), eq("claim-1"));
        verify(flowable).getCmmnCaseDefinition(eq(a), any(), eq("demo-1"));
    }

    @Test
    void aScopedCallerReachesOnlyTheEnginesItMayRead() throws Exception {
        when(gate.readableEngineIds(any())).thenReturn(Set.of("a"));

        assertThat(engines(page("/api/cases"))).containsExactly("a READ 0/0");
        assertThat(engines(page("/api/cases?engineId=b"))).isEmpty();
        verify(flowable, never()).listCaseInstances(eq(b), any(), anyBoolean(), anyMap(), anyInt(), anyInt());
    }

    private void capable(String engineId, boolean cmmn) {
        when(registry.healthOf(engineId))
                .thenReturn(new EngineHealth(
                        true, "?", null, 0L, new EngineCapabilities(true, true, true, cmmn, true), null, null, null));
    }

    private void holds(EngineConfig engine, CaseInstanceRecord... cases) {
        List<CaseInstanceRecord> all = List.of(cases);
        when(flowable.listCaseInstances(eq(engine), any(), anyBoolean(), anyMap(), anyInt(), anyInt()))
                .thenAnswer(call -> {
                    int start = Math.min(call.getArgument(4, Integer.class), all.size());
                    int end = Math.min(start + call.getArgument(5, Integer.class), all.size());
                    return new CaseInstancePage(all.subList(start, end), all.size(), start, end - start);
                });
    }

    private static CaseInstanceRecord running(String id, int day) {
        return running(id, "demo-1", null, day);
    }

    private static CaseInstanceRecord running(String id, String definitionId, String businessKey, int day) {
        return new CaseInstanceRecord(
                id,
                null,
                businessKey,
                definitionId,
                null,
                null,
                "2026-12-0" + day + "T00:00:00Z",
                null,
                null,
                "active",
                null,
                null,
                "");
    }

    private JsonNode page(String url) throws Exception {
        MockHttpServletResponse response = mvc.perform(url(url)).andReturn().getResponse();
        assertThat(response.getStatus()).as(response.getContentAsString()).isEqualTo(HttpStatus.OK.value());
        return JSON.readTree(response.getContentAsString());
    }

    private static MockHttpServletRequestBuilder url(String url) {
        return get(java.net.URI.create(url.replace(" ", "%20")));
    }

    private static String next(String url, JsonNode page) {
        return url + "&cursor=" + page.path("nextCursor").asText();
    }

    private static List<String> ids(JsonNode page) {
        List<String> ids = new ArrayList<>();
        page.path("rows").forEach(row -> ids.add(row.path("caseInstanceId").asText()));
        return ids;
    }

    /** "id OUTCOME read/total", plus the error of a failed engine. */
    private static List<String> engines(JsonNode page) {
        List<String> texts = new ArrayList<>();
        page.path("engines")
                .forEach(e -> texts.add(e.path("engineId").asText() + " "
                        + e.path("outcome").asText() + " " + e.path("read") + "/" + e.path("total")
                        + (e.path("error").isTextual() ? " " + e.path("error").asText() : "")));
        return texts;
    }
}
