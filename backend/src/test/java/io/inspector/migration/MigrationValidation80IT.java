package io.inspector.migration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.inspector.support.EngineSeed;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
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
 * Rung 4 (#968): the single-instance pre-check on REAL flowable-rest 8.0.0, the first version with
 * {@code POST /runtime/process-instances/{id}/validate-migration}. Through the BFF's own preview
 * route: a clean mapping comes back engine-validated with an empty message list, a mapping the
 * engine rejects comes back with the engine's own sentence next to the static findings, and the
 * instance is untouched either way.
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
class MigrationValidation80IT {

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
    void deployTwoVersions() {
        engine = EngineSeed.requireReachable(ENGINE_URL, "--profile flowable-80");
        // v1 parks on user task reviewTask; v2 renames it to approveTask (no auto-map possible).
        fromDefinitionId = definitionId(EngineSeed.deployNewVersion(engine, "demoMigration", V1));
        toDefinitionId = definitionId(EngineSeed.deployNewVersion(engine, "demoMigration", V2));
        // Fail-closed until the first health probe answers.
        await().atMost(60, TimeUnit.SECONDS).pollInterval(1, TimeUnit.SECONDS).until(() -> capability("migration"));
    }

    @AfterAll
    void deleteOwnInstances() {
        started.forEach(id -> EngineSeed.deleteInstanceQuietly(engine, id));
    }

    @Test
    void theEngineListAdvertisesTheValidatorOn80() throws Exception {
        assertThat(capability("migrationValidation")).isTrue();
    }

    @Test
    void aCleanMappingIsEngineValidatedWithNoMessagesAndTheInstanceIsUntouched() throws Exception {
        String instanceId = startParked();
        String taskId = onlyTaskId(instanceId);

        JsonNode preview = preview(
                instanceId,
                Map.of(
                        "toDefinitionId",
                        toDefinitionId,
                        "mappings",
                        List.of(Map.of("fromActivityId", "reviewTask", "toActivityId", "approveTask"))));

        assertThat(preview.path("executable").asBoolean(false)).isTrue();
        assertThat(preview.path("engineValidated").asBoolean(false)).isTrue();
        assertThat(preview.path("engineMessages").isArray()).isTrue();
        assertThat(preview.path("engineMessages")).isEmpty();
        assertThat(preview.path("banner").asText()).contains("Flowable's own migration validator");
        assertUnchanged(instanceId, taskId);
    }

    @Test
    void aMappingTheEngineRejectsCarriesTheEnginesOwnSentenceNextToTheStaticFinding() throws Exception {
        String instanceId = startParked();
        String taskId = onlyTaskId(instanceId);

        // No override for the renamed task: the static diff flags it AND the engine says so itself.
        JsonNode preview = preview(instanceId, Map.of("toDefinitionId", toDefinitionId));

        assertThat(preview.path("executable").asBoolean(true)).isFalse();
        assertThat(preview.path("activities").get(0).path("status").asText()).isEqualTo("FLAGGED_UNMAPPED");
        assertThat(preview.path("engineValidated").asBoolean(false)).isTrue();
        List<String> messages = new ArrayList<>();
        preview.path("engineMessages").forEach(node -> messages.add(node.asText()));
        assertThat(messages)
                .containsExactly("Process instance (id:'" + instanceId
                        + "') has a running Activity (id:'reviewTask') that is not mapped for migration"
                        + " (Or its Multi-Instance parent)");
        assertUnchanged(instanceId, taskId);
    }

    /* ------------------------------------- plumbing ------------------------------------- */

    private JsonNode preview(String instanceId, Map<String, Object> body) throws Exception {
        ResponseEntity<String> response = rest.withBasicAuth("admin", "dev")
                .postForEntity("/api/instances/" + ENGINE + "/" + instanceId + "/migrate/preview", body, String.class);
        assertThat(response.getStatusCode())
                .as("preview body: %s", response.getBody())
                .isEqualTo(HttpStatus.OK);
        return mapper.readTree(response.getBody());
    }

    private boolean capability(String name) throws Exception {
        JsonNode engines = mapper.readTree(rest.withBasicAuth("viewer", "dev")
                .getForEntity("/api/engines", String.class)
                .getBody());
        for (JsonNode e : engines) {
            if (ENGINE.equals(e.path("id").asText())) {
                return e.path("capabilities").path(name).asBoolean(false);
            }
        }
        return false;
    }

    @SuppressWarnings("unchecked")
    private String startParked() {
        Map<String, Object> startedInstance = engine.post()
                .uri("/runtime/process-instances")
                .contentType(MediaType.APPLICATION_JSON)
                .body(Map.of("processDefinitionId", fromDefinitionId))
                .retrieve()
                .body(Map.class);
        String id = String.valueOf(startedInstance.get("id"));
        started.add(id);
        return id;
    }

    /** Side-effect-free: same definition, same active activity, the SAME task row. */
    @SuppressWarnings("unchecked")
    private void assertUnchanged(String instanceId, String taskIdBefore) {
        Map<String, Object> instance = engine.get()
                .uri("/runtime/process-instances/" + instanceId)
                .retrieve()
                .body(Map.class);
        assertThat(instance.get("processDefinitionId")).isEqualTo(fromDefinitionId);
        Map<String, Object> executions = engine.get()
                .uri("/runtime/executions?processInstanceId=" + instanceId + "&size=50")
                .retrieve()
                .body(Map.class);
        assertThat(((List<Map<String, Object>>) executions.get("data"))
                        .stream()
                                .map(row -> row.get("activityId"))
                                .filter(Objects::nonNull)
                                .map(String::valueOf)
                                .toList())
                .containsExactly("reviewTask");
        assertThat(onlyTaskId(instanceId)).isEqualTo(taskIdBefore);
    }

    @SuppressWarnings("unchecked")
    private String onlyTaskId(String instanceId) {
        Map<String, Object> page = engine.get()
                .uri("/runtime/tasks?processInstanceId=" + instanceId)
                .retrieve()
                .body(Map.class);
        List<Map<String, Object>> data = (List<Map<String, Object>>) page.get("data");
        assertThat(data).hasSize(1);
        return String.valueOf(data.get(0).get("id"));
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
