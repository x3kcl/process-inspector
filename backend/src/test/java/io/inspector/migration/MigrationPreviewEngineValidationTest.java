package io.inspector.migration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import io.inspector.action.TicketPolicy;
import io.inspector.audit.AuditEntry;
import io.inspector.audit.AuditService;
import io.inspector.audit.ProtectedDefinitionRepository;
import io.inspector.audit.ProtectedInstanceRepository;
import io.inspector.audit.ProtectionGuard;
import io.inspector.client.ExecutionRecords;
import io.inspector.client.GuardedCaller.CallPriority;
import io.inspector.client.MigrationDocument;
import io.inspector.client.ProcessApiClient;
import io.inspector.client.ProcessInstanceRecords;
import io.inspector.client.RepositoryRecords;
import io.inspector.config.AuditProperties;
import io.inspector.config.InspectorProperties;
import io.inspector.config.InspectorProperties.EngineEnvironment;
import io.inspector.config.InspectorProperties.EngineMode;
import io.inspector.registry.EngineCapabilities;
import io.inspector.registry.EngineHealth;
import io.inspector.registry.EngineRegistry;
import io.inspector.security.OidcProperties;
import io.inspector.security.RbacAuthorizer;
import io.inspector.security.reauth.DangerousActionReauthGate;
import io.inspector.support.TestEngines;
import io.inspector.surgery.BpmnStructureService;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.http.HttpStatus;
import org.springframework.security.authentication.TestingAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.ResourceAccessException;

/**
 * Rung 1 for the gating around the engine validator (#968): WHEN the pre-check may call {@code
 * validate-migration}, and what a failed call does to the result. {@code client} is our own seam,
 * mocked for call order and failure handling only; the validator's real answers are rung 4
 * ({@code MigrationValidateWireIT}, {@code MigrationValidation80IT}).
 */
class MigrationPreviewEngineValidationTest {

    private static final String DEV = "dev-engine";
    private static final String FROM_DEF_ID = "demoMigration:1:def-1";
    private static final String TO_DEF_ID = "demoMigration:2:def-2";

    private final ProcessApiClient client = mock(ProcessApiClient.class);
    private final AuditService audit = mock(AuditService.class);
    private final RbacAuthorizer rbac = mock(RbacAuthorizer.class);
    private final ProtectedInstanceRepository protectedInstances = mock(ProtectedInstanceRepository.class);
    private final ProtectedDefinitionRepository protectedDefinitions = mock(ProtectedDefinitionRepository.class);
    private final Authentication admin = new TestingAuthenticationToken("admin", "n/a", "ROLE_ADMIN");

    @Test
    void on80_anEmptyMessageListMarksThePreCheckEngineValidated() throws IOException {
        MigrationService service = serviceOn("8.0.0");
        when(client.validateMigration(any(), any(), any(), any())).thenReturn(List.of());

        MigrationPreview preview = service.preview(DEV, "pi-1", request(), admin);

        assertThat(preview.engineValidated()).isTrue();
        assertThat(preview.engineMessages()).isEmpty();
        assertThat(preview.banner())
                .contains("Flowable's own migration validator")
                .doesNotContain("exposes no migration validator");
        // One read-lane call, with exactly the document the pre-check shows and execute would send.
        ArgumentCaptor<MigrationDocument> sent = ArgumentCaptor.forClass(MigrationDocument.class);
        verify(client, times(1)).validateMigration(any(), eq(CallPriority.INTERACTIVE), eq("pi-1"), sent.capture());
        assertThat(sent.getValue().toProcessDefinitionId()).isEqualTo(TO_DEF_ID);
        assertThat(preview.restBody().get("toProcessDefinitionId")).isEqualTo(TO_DEF_ID);
    }

    @Test
    void on80_engineMessagesAreCarriedVerbatimAndNeverBlock() throws IOException {
        MigrationService service = serviceOn("8.0.0");
        when(client.validateMigration(any(), any(), any(), any()))
                .thenReturn(List.of("first engine sentence", "second engine sentence"));

        MigrationPreview preview = service.preview(DEV, "pi-1", request(), admin);

        assertThat(preview.engineValidated()).isTrue();
        assertThat(preview.engineMessages()).containsExactly("first engine sentence", "second engine sentence");
        // Advisory only: the BFF's own verdict (the fixture auto-maps) is not touched by the list.
        assertThat(preview.executable()).isTrue();
    }

    @Test
    void on80_aValidatorThatDoesNotAnswerLeavesTheEstimateStandingAndSaysSo() throws IOException {
        MigrationService service = serviceOn("8.0.0");
        when(client.validateMigration(any(), any(), any(), any()))
                .thenThrow(new ResourceAccessException("Read timed out"));

        MigrationPreview preview = service.preview(DEV, "pi-1", request(), admin);

        assertThat(preview.engineValidated()).isFalse();
        assertThat(preview.engineMessages()).isNull();
        assertThat(preview.executable()).isTrue();
        assertThat(preview.banner())
                .contains("validator did not answer")
                .doesNotContain("exposes no migration validator");
        verify(client, times(1)).validateMigration(any(), any(), any(), any()); // never retried
    }

    @Test
    void on80_aValidatorErrorStatusIsTheSameNonBlockingNote() throws IOException {
        MigrationService service = serviceOn("8.0.0");
        when(client.validateMigration(any(), any(), any(), any()))
                .thenThrow(new HttpServerErrorException(HttpStatus.INTERNAL_SERVER_ERROR));

        MigrationPreview preview = service.preview(DEV, "pi-1", request(), admin);

        assertThat(preview.engineValidated()).isFalse();
        assertThat(preview.engineMessages()).isNull();
        assertThat(preview.banner()).contains("validator did not answer");
    }

    @Test
    void below80_theValidatorIsNeverCalledAndThePreCheckIsUnchanged() throws IOException {
        // 7.2 answers 500 "No endpoint" for the route: a probe would feed the circuit breaker.
        MigrationService service = serviceOn("7.2.0");

        MigrationPreview preview = service.preview(DEV, "pi-1", request(), admin);

        verify(client, never()).validateMigration(any(), any(), any(), any());
        assertThat(preview.engineValidated()).isFalse();
        assertThat(preview.engineMessages()).isNull();
        assertThat(preview.banner()).isEqualTo(MigrationPreview.BANNER);
    }

    @Test
    void on80_executeDoesNotCallTheValidatorAndItsAuditRowSaysNotValidated() throws IOException {
        MigrationService service = serviceOn("8.0.0");
        when(client.validateMigration(any(), any(), any(), any())).thenReturn(List.of());
        MigrationPreview preview = service.preview(DEV, "pi-1", request(), admin);
        MigrationRequest execute = new MigrationRequest(
                null,
                null,
                null,
                "operator requested migration for INC-42",
                null,
                "ORD-77",
                preview.fromDefinitionId(),
                preview.activityStateDigest());

        service.execute(DEV, "pi-1", execute, admin);

        verify(client, times(1)).validateMigration(any(), any(), any(), any()); // the preview's, no second
        verify(client).migrateInstance(any(), eq(CallPriority.INTERACTIVE), eq("pi-1"), any());
        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, Object>> payload = ArgumentCaptor.forClass(Map.class);
        verify(audit).beginPending(any(), any(), any(), any(), any(), any(), any(), payload.capture(), any());
        // Truthful: the validator ran for the pre-check, not for this execute.
        assertThat(payload.getValue().get("engineValidated")).isEqualTo(false);
    }

    /* ------------------------------------------------------------------------------------ */

    private static MigrationRequest request() {
        return new MigrationRequest(null, null, null, "operator requested migration", null, "ORD-77", null, null);
    }

    private MigrationService serviceOn(String version) throws IOException {
        EngineRegistry registry = new EngineRegistry(new InspectorProperties(
                null,
                null,
                null,
                null,
                List.of(TestEngines.engine(DEV, "http://localhost:1", EngineEnvironment.DEV, EngineMode.READ_WRITE))));
        registry.updateHealth(
                DEV,
                new EngineHealth(
                        true, version, null, 0, EngineCapabilities.fromVersion(version, true), null, null, null));

        when(rbac.hasRoleOn(any(), any(), any())).thenReturn(true);
        when(protectedInstances.findById(any())).thenReturn(Optional.empty());
        when(protectedDefinitions.findById(any())).thenReturn(Optional.empty());
        when(audit.beginPending(any(), any(), any(), any(), any(), any(), any(), any(), any()))
                .thenReturn(new AuditEntry(
                        UUID.nameUUIDFromBytes("audit".getBytes(StandardCharsets.UTF_8)),
                        "corr-1",
                        "admin",
                        Instant.parse("2026-07-20T12:00:00Z"),
                        DEV,
                        null,
                        "pi-1",
                        MigrationService.MIGRATE_ACTION,
                        null,
                        null,
                        null,
                        false));

        Map<String, Object> running = new HashMap<>();
        running.put("id", "pi-1");
        running.put("processDefinitionId", FROM_DEF_ID);
        running.put("suspended", false);
        running.put("businessKey", "ORD-77");
        when(client.getRuntimeProcessInstance(any(), eq(CallPriority.INTERACTIVE), eq("pi-1")))
                .thenReturn(ProcessInstanceRecords.instance(running));
        Map<String, Object> targetDef = new HashMap<>();
        targetDef.put("id", TO_DEF_ID);
        targetDef.put("key", "demoMigration");
        targetDef.put("version", 2);
        when(client.latestProcessDefinitionByKey(any(), eq(CallPriority.INTERACTIVE), eq("demoMigration")))
                .thenReturn(RepositoryRecords.definitionPage(List.of(targetDef)));
        for (String definitionId : List.of(FROM_DEF_ID, TO_DEF_ID)) {
            when(client.getProcessDefinitionModel(any(), eq(CallPriority.INTERACTIVE), eq(definitionId)))
                    .thenReturn(modelJson());
            when(client.processDefinitionResourceData(any(), eq(CallPriority.INTERACTIVE), eq(definitionId)))
                    .thenReturn(xml());
        }
        when(client.listExecutions(any(), eq(CallPriority.INTERACTIVE), eq("pi-1"), anyInt()))
                .thenReturn(ExecutionRecords.executionPage(List.of(Map.of("id", "pi-1", "activityId", "stepOne")), 1));

        return new MigrationService(
                registry,
                client,
                new BpmnStructureService(client),
                rbac,
                audit,
                new ProtectionGuard(protectedInstances, protectedDefinitions, rbac),
                new TicketPolicy(new AuditProperties(null, null, null)),
                new DangerousActionReauthGate(
                        new OidcProperties(null, false, null),
                        Clock.fixed(Instant.parse("2026-07-25T12:00:00Z"), ZoneOffset.UTC)));
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> modelJson() throws IOException {
        try (InputStream in = MigrationPreviewEngineValidationTest.class.getResourceAsStream(
                "/surgery/demo-flow-surgery-model.json")) {
            return new com.fasterxml.jackson.databind.ObjectMapper().readValue(in, Map.class);
        }
    }

    private static String xml() throws IOException {
        try (InputStream in = MigrationPreviewEngineValidationTest.class.getResourceAsStream(
                "/surgery/demo-flow-surgery.bpmn20.xml")) {
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }
}
