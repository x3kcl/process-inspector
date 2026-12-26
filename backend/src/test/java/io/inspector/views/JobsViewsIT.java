package io.inspector.views;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.boot.resttestclient.autoconfigure.AutoConfigureTestRestTemplate;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;

/**
 * Rung 4 (#982): the page of a saved and a team view (V33) against a REAL Postgres 16. A name is
 * taken per page, and a row written without a page (every row from before V33, and an older BFF
 * during a rollback) is a search view.
 *
 * <p>DB-only (no engine call) — LOCAL-ONLY like the other view store ITs.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("it-actions")
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
@AutoConfigureTestRestTemplate
class JobsViewsIT {

    private static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    static {
        POSTGRES.start();
    }

    @DynamicPropertySource
    static void datasource(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
    }

    @Autowired
    TestRestTemplate rest;

    @Autowired
    ObjectMapper mapper;

    @Autowired
    JdbcTemplate jdbc;

    @BeforeEach
    void clean() {
        jdbc.update("DELETE FROM saved_view");
        jdbc.update("DELETE FROM shared_view");
    }

    private HttpStatus send(HttpMethod method, String path, Map<String, String> body) {
        ResponseEntity<String> res =
                rest.withBasicAuth("admin", "dev").exchange(path, method, new HttpEntity<>(body), String.class);
        return HttpStatus.valueOf(res.getStatusCode().value());
    }

    private JsonNode list(String path) throws Exception {
        return mapper.readTree(rest.withBasicAuth("admin", "dev")
                .getForEntity(path, String.class)
                .getBody());
    }

    @Test
    void savingAJobsViewKeepsTheSearchViewOfTheSameName() throws Exception {
        send(HttpMethod.PUT, "/api/views", Map.of("name", "Payments", "search", "status=FAILED"));
        send(HttpMethod.PUT, "/api/views", Map.of("page", "jobs", "name", "Payments", "search", "lane=timer"));
        send(HttpMethod.PUT, "/api/views", Map.of("page", "jobs", "name", "Payments", "search", "lane=deadletter"));

        JsonNode views = list("/api/views");

        assertThat(views).hasSize(2);
        assertThat(views.findValuesAsText("page")).containsExactlyInAnyOrder("search", "jobs");
        assertThat(views.findValuesAsText("search")).containsExactlyInAnyOrder("status=FAILED", "lane=deadletter");
    }

    @Test
    void aTeamNameIsTakenPerPage() throws Exception {
        Map<String, String> jobs = Map.of("page", "jobs", "name", "Payments", "search", "lane=deadletter");

        assertThat(send(HttpMethod.POST, "/api/team-views", Map.of("name", "Payments", "search", "status=FAILED")))
                .isEqualTo(HttpStatus.OK);
        assertThat(send(HttpMethod.POST, "/api/team-views", jobs)).isEqualTo(HttpStatus.OK);
        assertThat(send(HttpMethod.POST, "/api/team-views", jobs)).isEqualTo(HttpStatus.CONFLICT);
        assertThat(list("/api/team-views").findValuesAsText("page")).containsExactlyInAnyOrder("search", "jobs");
    }

    @Test
    void aRowWithoutAPageIsASearchView() throws Exception {
        jdbc.update("INSERT INTO saved_view (owner, name, search, created_at) VALUES ('admin', 'Old', 'a=b', now())");

        assertThat(list("/api/views").findValuesAsText("page")).containsExactly("search");
    }
}
