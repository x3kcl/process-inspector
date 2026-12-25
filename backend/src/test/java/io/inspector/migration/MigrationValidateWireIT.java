package io.inspector.migration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.inspector.support.EngineSeed;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.client.RestClient;

/**
 * Rung 4 wire spike (#967): what {@code POST /runtime/process-instances/{id}/validate-migration}
 * really answers on flowable-rest 7.2.0 and 8.0.0. No BFF, no Spring context: a plain client
 * against the leg's engine ({@code PI_ENGINE_7_PORT}, as in {@code EngineVersionCanaryIT}).
 *
 * <p>Measured 2026-12-25:
 *
 * <ul>
 *   <li><b>8.0.0</b>: 200 and a body with exactly one key, {@code validationMessages} (a string
 *       list). There is no {@code migrationValid} flag: an empty list is the "valid" answer. A
 *       document the engine rejects is ALSO 200, with one sentence per problem. Only an unknown
 *       instance id is an error status (404). The instance is not touched.
 *   <li><b>7.2.0</b>: the route does not exist. The engine answers <b>500</b> (not 404) with
 *       {@code "No endpoint POST …/validate-migration."}.
 * </ul>
 *
 * <p>The two 8.0 bodies are saved under {@code src/test/resources/wire/8.0/}; the 8.0 tests compare
 * the live answer with them so the fixtures cannot drift from the engine.
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class MigrationValidateWireIT {

    private static final String ENGINE_URL =
            "http://localhost:" + System.getenv().getOrDefault("PI_ENGINE_7_PORT", "8083") + "/flowable-rest/service";
    private static final Path V1 = Path.of("..", "docker", "processes", "demo-migration-v1.bpmn20.xml");
    private static final Path V2 = Path.of("..", "docker", "processes", "demo-migration-v2.bpmn20.xml");
    private static final Path WIRE = Path.of("src", "test", "resources", "wire", "8.0");
    private static final String UUID_PATTERN = "[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}";

    private final ObjectMapper mapper = new ObjectMapper();
    private final List<String> started = new ArrayList<>();
    private RestClient engine;
    private String version;
    private String fromDefinitionId;
    private String toDefinitionId;

    @BeforeAll
    void deployTwoVersions() {
        engine = EngineSeed.requireReachable(ENGINE_URL, "--profile flowable-72 or --profile flowable-80");
        version = String.valueOf(engine.get()
                .uri("/management/engine")
                .retrieve()
                .body(Map.class)
                .get("version"));
        // A leg pointed at any other version would skip every test below and still look green.
        assertThat(version).containsPattern("^(7\\.2|8\\.0)\\.");
        // v1 parks on user task reviewTask; v2 renames it to approveTask (no auto-map possible).
        fromDefinitionId = definitionId(EngineSeed.deployNewVersion(engine, "demoMigration", V1));
        toDefinitionId = definitionId(EngineSeed.deployNewVersion(engine, "demoMigration", V2));
    }

    @AfterAll
    void deleteOwnInstances() {
        started.forEach(id -> EngineSeed.deleteInstanceQuietly(engine, id));
    }

    @Test
    void on80_aValidDocumentAnswers200WithAnEmptyMessageListAndChangesNothing() throws Exception {
        assumeTrue(version.startsWith("8.0."));
        String instanceId = startParked();
        String taskId = onlyTaskId(instanceId);

        ResponseEntity<String> response = validate(
                instanceId,
                Map.of(
                        "toProcessDefinitionId",
                        toDefinitionId,
                        "activityMappings",
                        List.of(Map.of("fromActivityId", "reviewTask", "toActivityId", "approveTask"))));

        assertThat(response.getStatusCode().value()).isEqualTo(200);
        assertThat(response.getHeaders().getContentType().isCompatibleWith(MediaType.APPLICATION_JSON))
                .isTrue();
        JsonNode body = mapper.readTree(response.getBody());
        assertThat(fieldNames(body)).containsExactly("validationMessages");
        assertThat(body.path("validationMessages").isArray()).isTrue();
        assertThat(body.path("validationMessages")).isEmpty();
        assertThat(body).isEqualTo(fixture("validate-migration-ok.json"));
        assertUnchanged(instanceId, taskId);
    }

    @Test
    void on80_aMissingMappingIsStill200AndNamesTheUnmappedActivity() throws Exception {
        assumeTrue(version.startsWith("8.0."));
        String instanceId = startParked();
        String taskId = onlyTaskId(instanceId);

        ResponseEntity<String> response = validate(instanceId, Map.of("toProcessDefinitionId", toDefinitionId));

        assertThat(response.getStatusCode().value()).isEqualTo(200);
        JsonNode body = mapper.readTree(response.getBody());
        assertThat(fieldNames(body)).containsExactly("validationMessages");
        assertThat(messages(body))
                .containsExactly("Process instance (id:'" + instanceId
                        + "') has a running Activity (id:'reviewTask') that is not mapped for migration"
                        + " (Or its Multi-Instance parent)");
        // The saved body carries the instance id of the recording run: compare with ids masked.
        assertThat(maskIds(response.getBody()))
                .isEqualTo(maskIds(Files.readString(WIRE.resolve("validate-migration-rejected.json"))));
        assertUnchanged(instanceId, taskId);
    }

    @Test
    void on80_aMappingToAnActivityTheTargetLacksIs200WithItsOwnMessage() throws Exception {
        assumeTrue(version.startsWith("8.0."));
        String instanceId = startParked();
        String taskId = onlyTaskId(instanceId);

        ResponseEntity<String> response = validate(
                instanceId,
                Map.of(
                        "toProcessDefinitionId",
                        toDefinitionId,
                        "activityMappings",
                        List.of(Map.of("fromActivityId", "reviewTask", "toActivityId", "ghost"))));

        assertThat(response.getStatusCode().value()).isEqualTo(200);
        assertThat(messages(mapper.readTree(response.getBody())))
                .containsExactly("Invalid mapping for 'reviewTask' to 'ghost', cannot be found in the process"
                        + " definition with id 'demoMigration'");
        assertUnchanged(instanceId, taskId);
    }

    @Test
    void on80_anUnknownTargetDefinitionIs200WithAMessageNotAnErrorStatus() throws Exception {
        assumeTrue(version.startsWith("8.0."));
        String instanceId = startParked();

        ResponseEntity<String> response = validate(instanceId, Map.of("toProcessDefinitionId", "nope:1:x"));

        assertThat(response.getStatusCode().value()).isEqualTo(200);
        assertThat(messages(mapper.readTree(response.getBody())))
                .containsExactly("Cannot find the process definition to migrate to, with [id:'nope:1:x']");
    }

    @Test
    void on80_anUnknownInstanceIs404() throws Exception {
        assumeTrue(version.startsWith("8.0."));

        ResponseEntity<String> response = validate("no-such-instance", Map.of("toProcessDefinitionId", toDefinitionId));

        assertThat(response.getStatusCode().value()).isEqualTo(404);
        assertThat(mapper.readTree(response.getBody()).path("exception").asText())
                .isEqualTo("Could not find a process instance with id 'no-such-instance'.");
    }

    @Test
    void on72_theRouteIsAbsentAndTheEngineAnswers500NotFound404() throws Exception {
        assumeTrue(version.startsWith("7.2."));
        String instanceId = startParked();
        String taskId = onlyTaskId(instanceId);

        ResponseEntity<String> response = validate(
                instanceId,
                Map.of(
                        "toProcessDefinitionId",
                        toDefinitionId,
                        "activityMappings",
                        List.of(Map.of("fromActivityId", "reviewTask", "toActivityId", "approveTask"))));

        assertThat(response.getStatusCode().value()).isEqualTo(500);
        JsonNode body = mapper.readTree(response.getBody());
        assertThat(body.path("message").asText()).isEqualTo("Internal server error");
        assertThat(body.path("exception").asText())
                .isEqualTo("No endpoint POST /flowable-rest/service/runtime/process-instances/" + instanceId
                        + "/validate-migration.");
        assertUnchanged(instanceId, taskId);
    }

    /* ------------------------------------------------------------------------------------- */

    /** POSTs the document and returns status + raw body whatever the status is. */
    private ResponseEntity<String> validate(String instanceId, Map<String, Object> document) {
        return engine.post()
                .uri("/runtime/process-instances/" + instanceId + "/validate-migration")
                .contentType(MediaType.APPLICATION_JSON)
                .body(document)
                .retrieve()
                .onStatus(status -> true, (request, response) -> {})
                .toEntity(String.class);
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
    private void assertUnchanged(String instanceId, String taskIdBefore) {
        Map<?, ?> instance = engine.get()
                .uri("/runtime/process-instances/" + instanceId)
                .retrieve()
                .body(Map.class);
        assertThat(instance.get("processDefinitionId")).isEqualTo(fromDefinitionId);
        assertThat(activeActivityIds(instanceId)).containsExactly("reviewTask");
        assertThat(onlyTaskId(instanceId)).isEqualTo(taskIdBefore);
    }

    @SuppressWarnings("unchecked")
    private List<String> activeActivityIds(String instanceId) {
        Map<String, Object> page = engine.get()
                .uri("/runtime/executions?processInstanceId=" + instanceId + "&size=50")
                .retrieve()
                .body(Map.class);
        return ((List<Map<String, Object>>) page.get("data"))
                .stream()
                        .map(row -> row.get("activityId"))
                        .filter(java.util.Objects::nonNull)
                        .map(String::valueOf)
                        .sorted()
                        .toList();
    }

    @SuppressWarnings("unchecked")
    private String onlyTaskId(String instanceId) {
        Map<String, Object> page = engine.get()
                .uri("/runtime/tasks?processInstanceId=" + instanceId)
                .retrieve()
                .body(Map.class);
        List<Map<String, Object>> data = (List<Map<String, Object>>) page.get("data");
        assertThat(data).hasSize(1);
        assertThat(data.get(0).get("taskDefinitionKey")).isEqualTo("reviewTask");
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

    private JsonNode fixture(String name) throws IOException {
        return mapper.readTree(Files.readString(WIRE.resolve(name)));
    }

    private static String maskIds(String body) {
        return body.replaceAll(UUID_PATTERN, "<id>");
    }

    private static List<String> fieldNames(JsonNode body) {
        List<String> names = new ArrayList<>();
        body.fieldNames().forEachRemaining(names::add);
        return names;
    }

    private static List<String> messages(JsonNode body) {
        List<String> out = new ArrayList<>();
        body.path("validationMessages").forEach(node -> out.add(node.asText()));
        return out;
    }
}
