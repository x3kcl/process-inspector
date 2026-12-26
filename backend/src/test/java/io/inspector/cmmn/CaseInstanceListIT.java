package io.inspector.cmmn;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.inspector.registry.EngineHealthService;
import io.inspector.support.EngineSeed;
import io.inspector.support.NoDbTestSupport;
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
import org.springframework.context.annotation.Import;
import org.springframework.core.io.FileSystemResource;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;
import org.springframework.web.client.RestClient;

/**
 * Rung 4 (engine-harness, #991): the case list against REAL Flowable 6.8 ({@code engine-a},
 * registered twice) and 7.1 ({@code engine-7}): which parameters the engines honour, the order by
 * start time and the page chain. Deploys two versions of a case definition with a key of its own,
 * plus a second key, so an ignored filter would show; deletes its deployments.
 *
 * <p>Locally: {@code COMPOSE_PROFILES=flowable-6,flowable-7 docker compose -f
 * docker/docker-compose.dev.yml up -d}.
 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {"ENGINE_A_PASSWORD=test", "ENGINE_7_PASSWORD=test"})
@ActiveProfiles("it-findings")
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
@Import(NoDbTestSupport.class)
@AutoConfigureTestRestTemplate
class CaseInstanceListIT {

    private static final Path MODEL = Path.of("..", "docker", "processes", "demo-case-migration-v1.cmmn.xml");
    private static final String KEY = "caseListIt";
    private static final String OTHER_KEY = "caseListItOther";
    /** Holds URL syntax: it must reach the engine as one value. */
    private static final String BUSINESS_KEY = "LIST 1&size=1";

    @Autowired
    TestRestTemplate rest;

    @Autowired
    ObjectMapper mapper;

    @Autowired
    EngineHealthService health;

    private RestClient six;
    private RestClient seven;
    private String firstVersionOn6;

    @BeforeAll
    void seed(@TempDir Path dir) throws IOException {
        EngineSeed.requireReachable(url("PI_ENGINE_A_PORT", "8081"), "");
        EngineSeed.requireReachable(url("PI_ENGINE_7_PORT", "8083"), "--profile flowable-7");
        six = EngineSeed.cmmnClient(url("PI_ENGINE_A_PORT", "8081"));
        seven = EngineSeed.cmmnClient(url("PI_ENGINE_7_PORT", "8083"));
        for (RestClient engine : List.of(six, seven)) {
            cleanup(engine); // what a killed run left behind
            deploy(engine, dir, KEY);
            deploy(engine, dir, OTHER_KEY);
            start(engine, KEY, BUSINESS_KEY);
            start(engine, KEY, "LIST 2");
            start(engine, OTHER_KEY, "LIST 1");
        }
        firstVersionOn6 = definitionId(six);
        for (RestClient engine : List.of(six, seven)) {
            deploy(engine, dir, KEY); // version 2
            start(engine, KEY, "LIST 3");
            EngineSeed.deleteCaseQuietly(engine, start(engine, KEY, "LIST ENDED"));
        }
        health.probeAll();
    }

    @AfterAll
    void cleanup() {
        cleanup(six);
        cleanup(seven);
    }

    @Test
    void theKeyFilterSelectsEveryVersionOfThatDefinitionOnBothMajors() throws Exception {
        JsonNode page = page("/api/cases?caseDefinitionKey=" + KEY);

        assertThat(engines(page)).containsExactly("engine-a READ 3/3", "engine-a-prod READ 3/3", "engine-7 READ 3/3");
        assertThat(page.get("rows")).hasSize(9).allSatisfy(row -> {
            assertThat(row.path("caseDefinitionKey").asText()).isEqualTo(KEY);
            assertThat(row.path("state").asText()).isEqualTo("ACTIVE");
        });
    }

    @Test
    void theDefinitionIdAndTheBusinessKeyNarrowFurther() throws Exception {
        JsonNode version1 = page("/api/cases?engineId=engine-a&caseDefinitionId=" + firstVersionOn6);
        assertThat(businessKeys(version1)).containsExactly("LIST 2", BUSINESS_KEY);
        assertThat(version1.get("rows"))
                .allSatisfy(row ->
                        assertThat(row.path("caseDefinitionVersion").asInt()).isEqualTo(1));

        JsonNode byBusinessKey = page("/api/cases?businessKey={businessKey}", BUSINESS_KEY);
        assertThat(engines(byBusinessKey))
                .containsExactly("engine-a READ 1/1", "engine-a-prod READ 1/1", "engine-7 READ 1/1");
        assertThat(businessKeys(byBusinessKey)).containsOnly(BUSINESS_KEY);
    }

    @Test
    void theEndedListHoldsOnlyTheEndedCase() throws Exception {
        JsonNode page = page("/api/cases?state=ended&caseDefinitionKey=" + KEY);

        assertThat(engines(page)).containsExactly("engine-a READ 1/1", "engine-a-prod READ 1/1", "engine-7 READ 1/1");
        assertThat(page.get("rows")).allSatisfy(row -> {
            assertThat(row.path("businessKey").asText()).isEqualTo("LIST ENDED");
            assertThat(row.path("state").asText()).isEqualTo("TERMINATED");
            assertThat(row.path("endTime").isTextual()).isTrue();
        });
    }

    @Test
    void anUnknownKeyIsAnEmptyListNotAnIgnoredFilter() throws Exception {
        assertThat(engines(page("/api/cases?caseDefinitionKey=" + KEY + "Nope")))
                .containsExactly("engine-a READ 0/0", "engine-a-prod READ 0/0", "engine-7 READ 0/0");
    }

    @Test
    void thePagesRunAcross68And71NewestFirstAndHoldEveryCaseOnce() throws Exception {
        String url = "/api/cases?size=2&caseDefinitionKey=" + KEY;
        JsonNode page = page(url);
        List<JsonNode> rows = new ArrayList<>();
        page.get("rows").forEach(rows::add);
        int pages = 1;
        while (page.path("nextCursor").isTextual() && pages < 20) {
            page = page(url + "&cursor=" + page.path("nextCursor").asText());
            page.get("rows").forEach(rows::add);
            pages++;
        }

        assertThat(pages).isEqualTo(5); // 9 cases: 2 + 2 + 2 + 2 + 1
        assertThat(rows)
                .extracting(row -> row.path("engineId").asText() + ":"
                        + row.path("caseInstanceId").asText())
                .hasSize(9)
                .doesNotHaveDuplicates();
        assertThat(rows)
                .extracting(row ->
                        OffsetDateTime.parse(row.path("startTime").asText()).toInstant())
                .isSortedAccordingTo(java.util.Comparator.reverseOrder());
    }

    private JsonNode page(String url, Object... variables) throws Exception {
        ResponseEntity<String> response =
                rest.withBasicAuth("viewer", "dev").getForEntity(url, String.class, variables);
        assertThat(response.getStatusCode()).as(response.getBody()).isEqualTo(HttpStatus.OK);
        return mapper.readTree(response.getBody());
    }

    private static List<String> engines(JsonNode page) {
        List<String> texts = new ArrayList<>();
        page.path("engines")
                .forEach(e -> texts.add(e.path("engineId").asText() + " "
                        + e.path("outcome").asText() + " " + e.path("read") + "/" + e.path("total")));
        return texts;
    }

    private static List<String> businessKeys(JsonNode page) {
        List<String> keys = new ArrayList<>();
        page.path("rows").forEach(row -> keys.add(row.path("businessKey").asText()));
        return keys;
    }

    private static void deploy(RestClient cmmn, Path dir, String key) throws IOException {
        Path file = Files.writeString(
                dir.resolve(key + ".cmmn.xml"), Files.readString(MODEL).replace("demoCaseMigration", key));
        MultiValueMap<String, Object> parts = new LinkedMultiValueMap<>();
        parts.add("file", new FileSystemResource(file));
        cmmn.post()
                .uri("/cmmn-repository/deployments")
                .contentType(MediaType.MULTIPART_FORM_DATA)
                .body(parts)
                .retrieve()
                .toBodilessEntity();
    }

    private static String start(RestClient cmmn, String key, String businessKey) {
        return cmmn.post()
                .uri("/cmmn-runtime/case-instances")
                .contentType(MediaType.APPLICATION_JSON)
                .body(Map.of("caseDefinitionKey", key, "businessKey", businessKey))
                .retrieve()
                .body(JsonNode.class)
                .path("id")
                .asText();
    }

    private static String definitionId(RestClient cmmn) {
        return cmmn.get()
                .uri("/cmmn-repository/case-definitions?latest=true&key=" + KEY)
                .retrieve()
                .body(JsonNode.class)
                .path("data")
                .path(0)
                .path("id")
                .asText();
    }

    private static void cleanup(RestClient cmmn) {
        EngineSeed.deleteCmmnDeploymentsQuietly(cmmn, KEY);
        EngineSeed.deleteCmmnDeploymentsQuietly(cmmn, OTHER_KEY);
    }

    private static String url(String portEnv, String port) {
        return "http://localhost:" + System.getenv().getOrDefault(portEnv, port) + "/flowable-rest/service";
    }
}
