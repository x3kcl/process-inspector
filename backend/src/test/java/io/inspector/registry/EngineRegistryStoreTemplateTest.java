package io.inspector.registry;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import io.inspector.audit.AuditEntry;
import io.inspector.audit.AuditService;
import io.inspector.config.InspectorProperties.EngineEnvironment;
import io.inspector.config.RegistryProperties;
import io.inspector.config.RegistryProperties.Source;
import io.inspector.security.RbacAuthorizer;
import io.inspector.security.mapping.MappingSource;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.Authentication;
import org.springframework.web.server.ResponseStatusException;

/** P-73a: a registry write with an unsafe telemetry template is a 400 before any audit row or save. */
class EngineRegistryStoreTemplateTest {

    private static final String BASE_URL = "https://93.184.216.34/service";

    private EngineRegistryRepository repo;
    private AuditService audit;
    private ApplicationEventPublisher events;
    private Authentication admin;
    private EngineRegistryStore store;

    @BeforeEach
    void setUp() {
        repo = mock(EngineRegistryRepository.class);
        audit = mock(AuditService.class);
        events = mock(ApplicationEventPublisher.class);
        RbacAuthorizer rbac = mock(RbacAuthorizer.class);
        admin = mock(Authentication.class);
        when(admin.getName()).thenReturn("reg-admin");
        when(rbac.canAdministerRegistry(admin)).thenReturn(true);
        when(rbac.oidcGroups(admin)).thenReturn(List.of());
        RegistryProperties props = new RegistryProperties(Source.DB, List.of("93.184.216.0/24"), Set.of());
        store = new EngineRegistryStore(
                repo,
                audit,
                events,
                props,
                rbac,
                Clock.fixed(Instant.parse("2026-12-25T12:00:00Z"), ZoneOffset.UTC),
                mock(RegistryWriteProposalRepository.class),
                mock(MappingSource.class),
                new RegistryPinRegistry(new RegistryUrlValidator(), props));
    }

    private static RegistryWrite write(String id, EngineEnvironment env, String template) {
        return new RegistryWrite(
                id, "Name", BASE_URL, env, null, null, template, null, "none", null, null, null, null, null, null, null,
                null, null, null, null, null, null, null, null, null, null, null);
    }

    private static EngineRegistryRow existingRow(String id) {
        EngineRegistryRow row = new EngineRegistryRow();
        row.setId(id);
        row.setTelemetryUrlTemplate("https://logs.example/?pi={processInstanceId}");
        return row;
    }

    @Test
    void addWithAJavascriptTemplateIsA400BeforeAnyAuditRowOrSave() {
        assertThatThrownBy(() -> store.add(
                        write("orders", EngineEnvironment.TEST, "javascript:alert('{processInstanceId}')"),
                        admin,
                        "adding a new engine"))
                .isInstanceOfSatisfying(
                        ResponseStatusException.class,
                        e -> assertThat(e.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST))
                .hasMessageContaining("telemetry-url-template")
                .hasMessageContaining("https");
        verifyNoInteractions(audit);
        verify(repo, never()).save(any());
        verifyNoInteractions(events);
    }

    @Test
    void editWithAJavascriptTemplateIsA400AndLeavesTheRowAlone() {
        EngineRegistryRow row = existingRow("orders");
        when(repo.findByIdAndRemovedAtIsNull("orders")).thenReturn(Optional.of(row));

        assertThatThrownBy(() -> store.edit(
                        "orders",
                        write("orders", EngineEnvironment.TEST, "javascript:alert(1)"),
                        admin,
                        "editing the engine"))
                .isInstanceOfSatisfying(
                        ResponseStatusException.class,
                        e -> assertThat(e.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST))
                .hasMessageContaining("telemetry-url-template");
        verifyNoInteractions(audit);
        verify(repo, never()).save(any());
        assertThat(row.getTelemetryUrlTemplate()).isEqualTo("https://logs.example/?pi={processInstanceId}");
    }

    @Test
    void anHttpTemplateIsRefusedOnAProdEngine() {
        assertThatThrownBy(() -> store.add(
                        write("orders", EngineEnvironment.PROD, "http://logs.example/?pi={processInstanceId}"),
                        admin,
                        "adding a new engine"))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("https");
        verifyNoInteractions(audit);
    }

    @Test
    void aGoodTemplateIsWrittenAndAudited() {
        when(audit.beginPending(any(), any(), any(), any(), any(), any(), any(), any()))
                .thenReturn(mock(AuditEntry.class));

        EngineRegistryRow row = store.add(
                write("orders", EngineEnvironment.PROD, "https://logs.example/?pi={processInstanceId}"),
                admin,
                "adding a new engine");

        assertThat(row.getTelemetryUrlTemplate()).isEqualTo("https://logs.example/?pi={processInstanceId}");
        verify(repo).save(row);
    }
}
