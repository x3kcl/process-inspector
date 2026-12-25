package io.inspector.migration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.inspector.support.EngineSeed;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.boot.resttestclient.autoconfigure.AutoConfigureTestRestTemplate;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.web.client.RestClient;
import org.testcontainers.containers.PostgreSQLContainer;

/**
 * Rung 4 (#969): cohort analysis on REAL flowable-rest 8.0.0. Three instances parked on a task the
 * target version renames: the stored analysis ends with "engine validated 3 of 3" and the engine's
 * own sentence grouped once for all three; with the mapping supplied it ends validated 3 of 3 with
 * no message. The analysis never migrates: all three stay on the source definition.
 *
 * <p>Locally: {@code COMPOSE_PROFILES=flowable-80 docker compose -f docker/docker-compose.dev.yml
 * up -d}. Seeds over REST only.
 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {"ENGINE_80_PASSWORD=test"})
@ActiveProfiles("it80-migration")
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
@AutoConfigureTestRestTemplate
class CohortValidation80IT {

    private static final String ENGINE = "engine-80";
    private static final String ENGINE_URL =
            "http://localhost:" + System.getenv().getOrDefault("PI_ENGINE_80_PORT", "8095") + "/flowable-rest/service";
    private static final Path V1 = Path.of("..", "docker", "processes", "demo-migration-v1.bpmn20.xml");
    private static final Path V2 = Path.of("..", "docker", "processes", "demo-migration-v2.bpmn20.xml");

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

    private final List<String> started = new ArrayList<>();
    private RestClient engine;
    private String fromDefinitionId;
    private String toDefinitionId;

    @BeforeAll
    void seedAThreeInstanceCohort() {
        engine = EngineSeed.requireReachable(ENGINE_URL, "--profile flowable-80");
        // A fresh version pair per run: the cohort is exactly the three instances started here.
        fromDefinitionId = definitionId(EngineSeed.deployNewVersion(engine, "demoMigration", V1));
        toDefinitionId = definitionId(EngineSeed.deployNewVersion(engine, "demoMigration", V2));
        for (int i = 0; i < 3; i++) {
            started.add(startParked());
        }
        await().atMost(60, TimeUnit.SECONDS).pollInterval(1, TimeUnit.SECONDS).until(this::migrationCapable);
    }

    @AfterAll
    void deleteOwnInstances() {
        started.forEach(id -> EngineSeed.deleteInstanceQuietly(engine, id));
    }

    @Test
    void aBrokenMappingEndsValidatedThreeOfThreeWithTheEngineSentenceGroupedOnce() throws Exception {
        JsonNode done = analyze(Map.of("fromDefinitionId", fromDefinitionId, "toDefinitionId", toDefinitionId));

        assertThat(done.path("instanceTotal").asInt(-1)).isEqualTo(3);
        assertThat(done.path("engineValidatedCount").asInt(-1)).isEqualTo(3);
        assertThat(done.path("engineMessages")).hasSize(1);
        assertThat(done.path("engineMessages").get(0).path("message").asText())
                .isEqualTo("Process instance (id:'…') has a running Activity (id:'reviewTask') that is not mapped"
                        + " for migration (Or its Multi-Instance parent)");
        assertThat(done.path("engineMessages").get(0).path("instances").asInt(-1))
                .isEqualTo(3);
        // The static estimate says the same, in its own words: nothing here is executable.
        assertThat(done.path("blockerCount").asInt(-1)).isEqualTo(3);
        assertThat(done.path("executableIds")).isEmpty();
        assertNothingMigrated();
    }

    @Test
    void aCleanMappingEndsValidatedThreeOfThreeWithNoMessage() throws Exception {
        Map<String, Object> filter = new HashMap<>();
        filter.put("fromDefinitionId", fromDefinitionId);
        filter.put("toDefinitionId", toDefinitionId);
        filter.put("mappings", List.of(Map.of("fromActivityId", "reviewTask", "toActivityId", "approveTask")));

        JsonNode done = analyze(filter);

        assertThat(done.path("instanceTotal").asInt(-1)).isEqualTo(3);
        assertThat(done.path("engineValidatedCount").asInt(-1)).isEqualTo(3);
        assertThat(done.path("engineMessages").isArray()).isTrue();
        assertThat(done.path("engineMessages")).isEmpty();
        assertThat(done.path("executableIds")).hasSize(3);
        assertNothingMigrated();
    }

    /* ------------------------------------- plumbing ------------------------------------- */

    private JsonNode analyze(Map<String, Object> filter) throws Exception {
        ResponseEntity<String> begun = rest.withBasicAuth("admin", "dev")
                .postForEntity("/api/migration/analyses?engineId=" + ENGINE, filter, String.class);
        assertThat(begun.getStatusCode()).as("start body: %s", begun.getBody()).isEqualTo(HttpStatus.OK);
        String id = mapper.readTree(begun.getBody()).path("id").asText();
        await().atMost(60, TimeUnit.SECONDS)
                .pollInterval(500, TimeUnit.MILLISECONDS)
                .until(() -> !"RUNNING".equals(analysis(id).path("status").asText()));
        JsonNode done = analysis(id);
        assertThat(done.path("status").asText()).isEqualTo("COMPLETED");
        return done;
    }

    private JsonNode analysis(String id) throws Exception {
        return mapper.readTree(rest.withBasicAuth("admin", "dev")
                .getForEntity("/api/migration/analyses/" + id, String.class)
                .getBody());
    }

    private boolean migrationCapable() throws Exception {
        JsonNode engines = mapper.readTree(rest.withBasicAuth("viewer", "dev")
                .getForEntity("/api/engines", String.class)
                .getBody());
        for (JsonNode e : engines) {
            if (ENGINE.equals(e.path("id").asText())) {
                return e.path("capabilities").path("migration").asBoolean(false);
            }
        }
        return false;
    }

    @SuppressWarnings("unchecked")
    private void assertNothingMigrated() {
        for (String id : started) {
            Map<String, Object> instance = engine.get()
                    .uri("/runtime/process-instances/" + id)
                    .retrieve()
                    .body(Map.class);
            assertThat(instance.get("processDefinitionId")).isEqualTo(fromDefinitionId);
        }
    }

    @SuppressWarnings("unchecked")
    private String startParked() {
        Map<String, Object> startedInstance = engine.post()
                .uri("/runtime/process-instances")
                .contentType(MediaType.APPLICATION_JSON)
                .body(Map.of("processDefinitionId", fromDefinitionId))
                .retrieve()
                .body(Map.class);
        return String.valueOf(startedInstance.get("id"));
    }

    @SuppressWarnings("unchecked")
    private String definitionId(int definitionVersion) {
        Map<String, Object> page = engine.get()
                .uri("/repository/process-definitions?key=demoMigration&version=" + definitionVersion)
                .retrieve()
                .body(Map.class);
        return String.valueOf(
                ((List<Map<String, Object>>) page.get("data")).get(0).get("id"));
    }
}
