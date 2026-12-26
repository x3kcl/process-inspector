package io.inspector.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.reset;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.inspector.audit.AuditEntry;
import io.inspector.audit.AuditEntryRepository;
import io.inspector.audit.AuditOutcome;
import io.inspector.audit.AuditService;
import io.inspector.security.ReadScopeGate;
import io.inspector.support.NoDbTestSupport;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.TestRestTemplate;
import org.springframework.boot.resttestclient.autoconfigure.AutoConfigureTestRestTemplate;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

/**
 * Rung 3 (#995): the operations log names what a configuration action changed, in the JSON list
 * and in the CSV export, instead of the {@code _inspector} sentinel — and it never names a case
 * on an engine the caller may not read. The payloads are the ones the writers store today
 * ({@code ProtectedInstanceService}, {@code EngineRegistryStore}, {@code AccessMappingAdminService}).
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
@Import(NoDbTestSupport.class)
@AutoConfigureTestRestTemplate
class AuditTargetApiSpringTest {

    private static final String PROTECT =
            "{\"engineId\":\"engine-a\",\"instanceId\":\"pi-7\",\"reason\":\"legal case\"}";

    @Autowired
    TestRestTemplate rest;

    @Autowired
    ObjectMapper mapper;

    @Autowired
    AuditEntryRepository repository;

    @MockitoBean
    ReadScopeGate gate;

    @AfterEach
    void resetMocks() {
        reset(repository, gate);
    }

    private void logHolds(String engineId, String instanceId, String action, String payload) {
        AuditEntry entry = new AuditEntry(
                UUID.randomUUID(),
                "corr-1",
                "k.meier",
                Instant.parse("2026-12-26T10:00:00Z"),
                engineId,
                null,
                instanceId,
                action,
                "a stated reason",
                null,
                payload,
                false);
        entry.close(AuditOutcome.ok, null, null, false);
        when(gate.readableEngineIds(any())).thenReturn(null);
        when(repository.findLog(any(), any(), any(), any(), any(), any())).thenReturn(List.of(entry));
    }

    private void configRow(String action, String payload) {
        logHolds(AuditService.CONFIG_ENGINE_ID, null, action, payload);
    }

    private JsonNode jsonRow(String user) throws Exception {
        String body = rest.withBasicAuth(user, "dev")
                .getForEntity("/api/audit", String.class)
                .getBody();
        return mapper.readTree(body).get(0);
    }

    /** The last cell of the one exported row. */
    private String csvTarget(String user) {
        String line = rest.withBasicAuth(user, "dev")
                .getForEntity("/api/audit/export", String.class)
                .getBody()
                .split("\n")[1];
        return line.substring(line.lastIndexOf(',') + 1);
    }

    @Test
    void aProtectRowNamesTheProtectedCaseForAnyReaderOfThatEngine() throws Exception {
        configRow("instance-protect", PROTECT);
        when(gate.canRead(any(), eq("engine-a"))).thenReturn(true);

        JsonNode row = jsonRow("viewer");

        assertThat(row.path("target").path("label").asText()).isEqualTo("engine-a:pi-7");
        assertThat(row.path("target").path("engineId").asText()).isEqualTo("engine-a");
        assertThat(row.path("target").path("instanceId").asText()).isEqualTo("pi-7");
        assertThat(row.path("engineId").asText()).isEqualTo(AuditService.CONFIG_ENGINE_ID); // the row is as stored
        assertThat(csvTarget("viewer")).isEqualTo("engine-a:pi-7");
    }

    @Test
    void anAdminWhoMayNotReadTheTargetEngineNeverLearnsTheCase() throws Exception {
        configRow("instance-protect", PROTECT);
        when(gate.canRead(any(), eq("engine-a"))).thenReturn(false);

        JsonNode row = jsonRow("admin");

        assertThat(row.path("target").path("label").asText()).isEqualTo("On an engine you cannot read");
        assertThat(row.toString()).doesNotContain("pi-7").doesNotContain("engine-a"); // the payload names it too
        assertThat(csvTarget("admin")).isEqualTo("On an engine you cannot read");
    }

    @Test
    void aDefinitionProtectRowNamesTheDefinition() throws Exception {
        configRow("definition-protect", "{\"engineId\":\"engine-a\",\"definitionKey\":\"payroll\",\"reason\":\"r\"}");
        when(gate.canRead(any(), eq("engine-a"))).thenReturn(true);

        JsonNode target = jsonRow("viewer").path("target");

        assertThat(target.path("label").asText()).isEqualTo("Definition payroll on engine-a");
        assertThat(target.path("instanceId").asText("")).isEmpty();
    }

    @Test
    void aRegistryProposalNamesTheEngine() throws Exception {
        configRow("registry-proposal", "{\"summary\":\"disable\",\"engineId\":\"orders-prod\",\"kind\":\"DISABLE\"}");
        when(gate.canRead(any(), eq("orders-prod"))).thenReturn(true);

        assertThat(jsonRow("admin").path("target").path("label").asText()).isEqualTo("Engine orders-prod");
        assertThat(csvTarget("admin")).isEqualTo("Engine orders-prod");
    }

    @Test
    void aDirectRegistryEditIsAnEngineAndNotACase() throws Exception {
        // EngineRegistryStore writes the engine id into BOTH coordinates of the row.
        logHolds("orders-prod", "orders-prod", "registry-edit", "{}");

        JsonNode target = jsonRow("admin").path("target");

        assertThat(target.path("label").asText()).isEqualTo("Engine orders-prod");
        assertThat(target.path("instanceId").asText("")).isEmpty();
    }

    @Test
    void anAccessGrantNamesTheGroupToAnAdminOnly() throws Exception {
        configRow("grant-proposal", "{\"summary\":\"+ops\",\"group\":\"ops-team\"}");

        assertThat(jsonRow("admin").path("target").path("label").asText()).isEqualTo("Access group ops-team");
        assertThat(csvTarget("admin")).isEqualTo("Access group ops-team");
        // The payload holds the group, and payloads of configuration rows are ADMIN only.
        assertThat(jsonRow("viewer").path("target").path("label").asText()).isEqualTo("Inspector settings");
        assertThat(csvTarget("viewer")).isEqualTo("Inspector settings");
    }

    @Test
    void anUnknownOrBrokenPayloadReadsInspectorSettings() throws Exception {
        for (String payload : new String[] {"{\"sha256\":\"x\"}", "[1]", "not json", null}) {
            configRow("config-scope-mapping-reload", payload);

            assertThat(jsonRow("admin").path("target").path("label").asText()).isEqualTo("Inspector settings");
            assertThat(csvTarget("admin")).isEqualTo("Inspector settings");
        }
    }

    @Test
    void anOrdinaryRowKeepsItsTarget() throws Exception {
        logHolds("engine-a", "pi-42", "retry-job", "{}");
        assertThat(jsonRow("viewer").path("target").path("label").asText()).isEqualTo("engine-a:pi-42");
        assertThat(jsonRow("viewer").path("target").path("instanceId").asText()).isEqualTo("pi-42");

        logHolds("engine-a", null, "bulk:retry-job", "{}");
        assertThat(jsonRow("viewer").path("target").path("label").asText()).isEqualTo("engine-a");
        assertThat(csvTarget("viewer")).isEqualTo("engine-a");
    }
}
