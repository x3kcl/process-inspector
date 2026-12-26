package io.inspector.registry;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import io.inspector.audit.AuditService;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.config.RegistryProperties;
import io.inspector.config.RegistryProperties.Source;
import io.inspector.security.RbacAuthorizer;
import io.inspector.security.mapping.MappingSource;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.security.core.Authentication;

/** Issue #1001: the database returns rows in any order (an update moves a row); the lists must not. */
class EngineRegistryStoreOrderTest {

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
        List<EngineRegistryRow> asStored =
                List.of(existingRow("engine-b"), existingRow("engine-7"), existingRow("engine-a"));
        when(repo.findAll()).thenReturn(asStored);
        when(repo.findByRemovedAtIsNull()).thenReturn(asStored);
    }

    private static EngineRegistryRow existingRow(String id) {
        EngineRegistryRow row = new EngineRegistryRow();
        row.setId(id);
        row.setName(id);
        row.setBaseUrl("https://engine.example/service");
        row.setEnvironment("dev");
        row.setMode("read-write");
        row.setLifecycle("active");
        row.setAuthType("none");
        return row;
    }

    @Test
    void theAdminListIsSortedByEngineId() {
        assertThat(store.findAllForAdmin())
                .extracting(EngineRegistryRow::getId)
                .containsExactly("engine-7", "engine-a", "engine-b");
    }

    @Test
    void theLiveRegistryIsSortedByEngineId() {
        assertThat(store.findLive()).extracting(EngineConfig::id).containsExactly("engine-7", "engine-a", "engine-b");
    }
}
