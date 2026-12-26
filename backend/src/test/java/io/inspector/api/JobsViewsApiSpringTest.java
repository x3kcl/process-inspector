package io.inspector.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.reset;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.inspector.support.NoDbTestSupport;
import io.inspector.views.SavedViewRepository;
import io.inspector.views.SharedViewRepository;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.boot.resttestclient.autoconfigure.AutoConfigureTestRestTemplate;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.ActiveProfiles;

/**
 * Rung 3 (#982): a saved or team view names the page it belongs to. The Jobs page keeps its one
 * engine under {@code engine}, the search page a list under {@code engines}; the governance scope of
 * a team view must come from the key the view's own page reads.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
@Import(NoDbTestSupport.class)
@AutoConfigureTestRestTemplate
class JobsViewsApiSpringTest {

    @Autowired
    TestRestTemplate rest;

    @Autowired
    ObjectMapper mapper;

    @Autowired
    SavedViewRepository savedViews;

    @Autowired
    SharedViewRepository sharedViews;

    @BeforeEach
    void echoSaves() {
        when(savedViews.save(any())).thenAnswer(inv -> inv.getArgument(0));
        when(sharedViews.saveAndFlush(any())).thenAnswer(inv -> inv.getArgument(0));
    }

    /** The mocks live in the cached context the other view tests share. */
    @AfterEach
    void forgetSaves() {
        reset(savedViews, sharedViews);
    }

    private ResponseEntity<String> send(HttpMethod method, String path, Map<String, String> body) {
        return rest.withBasicAuth("admin", "dev").exchange(path, method, new HttpEntity<>(body), String.class);
    }

    private JsonNode ok(ResponseEntity<String> res) throws Exception {
        assertThat(res.getStatusCode()).isEqualTo(HttpStatus.OK);
        return mapper.readTree(res.getBody());
    }

    @Test
    void aSavedViewKeepsItsPageAndWithoutOneIsASearchView() throws Exception {
        JsonNode jobs = ok(send(
                HttpMethod.PUT, "/api/views", Map.of("page", "jobs", "name", "Dead", "search", "lane=deadletter")));
        JsonNode search = ok(send(HttpMethod.PUT, "/api/views", Map.of("name", "Failed", "search", "status=FAILED")));

        assertThat(jobs.path("page").asText()).isEqualTo("jobs");
        assertThat(search.path("page").asText()).isEqualTo("search");
    }

    @Test
    void aJobsTeamViewIsScopedToTheEngineOfTheJobsPage() throws Exception {
        JsonNode view = ok(send(
                HttpMethod.POST,
                "/api/team-views",
                Map.of("page", "jobs", "name", "Dead on orders", "search", "engine=orders-prod&lane=deadletter")));

        assertThat(view.path("page").asText()).isEqualTo("jobs");
        assertThat(view.path("scopeEngineId").asText()).isEqualTo("orders-prod");
    }

    @Test
    void anEngineKeyThePageDoesNotReadNarrowsNothing() throws Exception {
        // /jobs?engines=orders-prod lists the jobs of every engine, so the label must say so.
        JsonNode view = ok(send(
                HttpMethod.POST,
                "/api/team-views",
                Map.of("page", "jobs", "name", "Not narrowed", "search", "engines=orders-prod&lane=deadletter")));

        assertThat(view.path("scopeEngineId").asText()).isEqualTo("*");
    }

    @Test
    void anUnknownPageIsRefused() {
        Map<String, String> body = Map.of("page", "elsewhere", "name", "X", "search", "a=b");

        assertThat(send(HttpMethod.PUT, "/api/views", body).getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(send(HttpMethod.POST, "/api/team-views", body).getStatusCode())
                .isEqualTo(HttpStatus.BAD_REQUEST);
    }
}
