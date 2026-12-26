package io.inspector.api;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.inspector.support.EngineSeed;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.boot.resttestclient.autoconfigure.AutoConfigureTestRestTemplate;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.web.client.RestClient;
import org.testcontainers.containers.PostgreSQLContainer;

/**
 * Rung 4 (engine-harness, #979, #980): the Jobs page against REAL Flowable 6.8 ({@code engine-a},
 * registered twice) and 7.1 ({@code engine-7}): element filter, sort by due date and the page
 * chain. Seeds timers over REST under a process and an element id of its own, so the element filter
 * is what separates its jobs from everything else on a shared stack; deletes what it started.
 *
 * <p>Locally: {@code COMPOSE_PROFILES=flowable-6,flowable-7 docker compose -f
 * docker/docker-compose.dev.yml up -d}.
 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {"ENGINE_A_PASSWORD=test", "ENGINE_7_PASSWORD=test"})
@ActiveProfiles("it-findings")
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
@AutoConfigureTestRestTemplate
class JobsExplorerPagingIT {

    private static final Path TIMER_BPMN = Path.of("..", "docker", "processes", "demo-timer-wait.bpmn20.xml");
    private static final String KEY = "jobsPagingIt";
    private static final String ELEMENT = "jobsPagingWait";
    private static final List<String> HOURS_ON_6 = List.of("PT900H", "PT100H", "PT500H", "PT300H", "PT700H");
    private static final List<String> HOURS_ON_7 = List.of("PT200H", "PT800H", "PT400H", "PT600H");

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

    private RestClient six;
    private RestClient seven;
    private final List<String> started6 = new ArrayList<>();
    private final List<String> started7 = new ArrayList<>();

    @BeforeAll
    void seed(@TempDir Path dir) throws IOException {
        six = EngineSeed.requireReachable(url("PI_ENGINE_A_PORT", "8081"), "");
        seven = EngineSeed.requireReachable(url("PI_ENGINE_7_PORT", "8083"), "--profile flowable-7");
        Path bpmn = Files.writeString(
                dir.resolve("jobs-paging.bpmn20.xml"),
                Files.readString(TIMER_BPMN).replace("demoTimerWait", KEY).replace("waitForDue", ELEMENT));
        EngineSeed.deployIfMissing(six, KEY, bpmn);
        EngineSeed.deployIfMissing(seven, KEY, bpmn);
        HOURS_ON_6.forEach(due -> started6.add(start(six, due)));
        HOURS_ON_7.forEach(due -> started7.add(start(seven, due)));
    }

    @AfterAll
    void cleanup() {
        started6.forEach(id -> EngineSeed.deleteInstanceQuietly(six, id));
        started7.forEach(id -> EngineSeed.deleteInstanceQuietly(seven, id));
    }

    @Test
    void theElementFilterSelectsOnlyItsJobsOnBothVersions() throws Exception {
        JsonNode page = page("/api/jobs?lane=timer&size=50&elementId=" + ELEMENT);

        assertThat(page.path("filterIgnoredEngines")).isEmpty();
        assertThat(positions(page)).containsExactly("engine-a 5/5", "engine-a-prod 5/5", "engine-7 4/4");
        assertThat(page.get("rows"))
                .allSatisfy(row -> assertThat(row.path("elementId").asText()).isEqualTo(ELEMENT));

        assertThat(page("/api/jobs?lane=timer&size=50&elementId=" + ELEMENT + "&withException=true")
                        .get("rows"))
                .isEmpty();
    }

    @Test
    void thePagesRunAcross68And71ByDueDateAndHoldEveryJobOnce() throws Exception {
        String url = "/api/jobs?lane=timer&size=4&elementId=" + ELEMENT;
        JsonNode page = page(url);
        assertThat(page.get("rows")).hasSize(4);
        assertThat(page.get("cappedEngines")).hasSize(3);
        List<JsonNode> rows = new ArrayList<>();
        page.get("rows").forEach(rows::add);
        int pages = 1;
        while (page.path("nextCursor").isTextual() && pages < 20) {
            page = page(url + "&cursor=" + page.path("nextCursor").asText());
            page.get("rows").forEach(rows::add);
            pages++;
        }

        assertThat(pages).isEqualTo(4); // 14 jobs: 4 + 4 + 4 + 2
        assertThat(page.get("cappedEngines")).isEmpty();
        assertThat(rows)
                .extracting(
                        row -> OffsetDateTime.parse(row.get("dueDate").asText()).toInstant())
                .isSorted();
        assertThat(rows.stream()
                        .map(row -> row.get("engineId").asText() + ":"
                                + row.get("processInstanceId").asText()))
                .doesNotHaveDuplicates()
                .hasSize(14)
                .containsAll(started7.stream().map(id -> "engine-7:" + id).toList())
                .containsAll(started6.stream().map(id -> "engine-a:" + id).toList());
    }

    @Test
    void theHistoryLaneIsReadWithoutAnError() throws Exception {
        JsonNode page = page("/api/jobs?lane=history");

        // sort=dueDate is a 400 on this lane; an unread engine would be named here.
        assertThat(page.get("cappedEngines")).isEmpty();
        assertThat(page.path("positions")).hasSize(3);
    }

    private JsonNode page(String url) throws Exception {
        ResponseEntity<String> response = rest.withBasicAuth("viewer", "dev").getForEntity(url, String.class);
        assertThat(response.getStatusCode()).as(response.getBody()).isEqualTo(HttpStatus.OK);
        return mapper.readTree(response.getBody());
    }

    private static List<String> positions(JsonNode page) {
        List<String> texts = new ArrayList<>();
        page.path("positions")
                .forEach(p -> texts.add(p.path("engineId").asText() + " " + p.path("read") + "/" + p.path("total")));
        return texts;
    }

    private static String start(RestClient engine, String due) {
        return EngineSeed.startInstance(
                engine, KEY, "it-jobs-paging", List.of(Map.of("name", "dueDuration", "type", "string", "value", due)));
    }

    private static String url(String portEnv, String port) {
        return "http://localhost:" + System.getenv().getOrDefault(portEnv, port) + "/flowable-rest/service";
    }
}
