package io.inspector.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import io.inspector.api.AdminEnginesController.AdminEngineDto;
import io.inspector.api.AdminEnginesController.EngineWriteRequest;
import io.inspector.audit.AuditEntry;
import io.inspector.audit.AuditService;
import io.inspector.client.ProcessApiClient;
import io.inspector.config.InspectorProperties;
import io.inspector.config.InspectorProperties.EngineEnvironment;
import io.inspector.config.RegistryProperties;
import io.inspector.config.RegistryProperties.Source;
import io.inspector.registry.EngineHealth;
import io.inspector.registry.EngineRegistry;
import io.inspector.registry.EngineRegistryRepository;
import io.inspector.registry.EngineRegistryRow;
import io.inspector.registry.EngineRegistryStore;
import io.inspector.registry.RegistryPinRegistry;
import io.inspector.registry.RegistryUrlValidator;
import io.inspector.registry.RegistryWriteProposalRepository;
import io.inspector.security.RbacAuthorizer;
import io.inspector.security.mapping.MappingSource;
import java.lang.reflect.RecordComponent;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.core.env.Environment;
import org.springframework.security.core.Authentication;

/**
 * #987, rung 1: a PUT replaces the whole registry entry, so the admin DTO must return EVERY field of
 * the write request, and the audit payload must show every one of them. The fields are read off the
 * record itself: a field added to {@link EngineWriteRequest} later is covered without editing this.
 */
class AdminEnginesFieldRoundTripTest {

    private static final String SECRET_VALUE = "the-secret-value";

    private final ObjectMapper mapper = new ObjectMapper().registerModule(new JavaTimeModule());
    private final List<Map<String, Object>> auditPayloads = new java.util.ArrayList<>();
    private final Authentication admin = mock(Authentication.class);
    private AdminEnginesController controller;

    @BeforeEach
    void setUp() {
        EngineRegistryRepository repo = mock(EngineRegistryRepository.class);
        AuditService audit = mock(AuditService.class);
        RbacAuthorizer rbac = mock(RbacAuthorizer.class);
        Environment env = mock(Environment.class);
        EngineRegistry registry = mock(EngineRegistry.class);
        when(env.getProperty(any())).thenReturn(SECRET_VALUE);
        when(registry.healthOf(any())).thenReturn(EngineHealth.unknown());
        when(admin.getName()).thenReturn("reg-admin");
        when(rbac.canAdministerRegistry(admin)).thenReturn(true);
        when(repo.save(any())).thenAnswer(inv -> {
            EngineRegistryRow row = inv.getArgument(0);
            when(repo.findByIdAndRemovedAtIsNull(row.getId())).thenReturn(Optional.of(row));
            return row;
        });
        when(audit.beginPending(any(), any(), any(), any(), any(), any(), any(), any()))
                .thenAnswer(inv -> {
                    auditPayloads.add(inv.getArgument(7));
                    return mock(AuditEntry.class);
                });
        RegistryProperties props = new RegistryProperties(Source.DB, List.of("93.184.216.0/24"), Set.of());
        RegistryPinRegistry pins = new RegistryPinRegistry(new RegistryUrlValidator(), props);
        EngineRegistryStore store = new EngineRegistryStore(
                repo,
                audit,
                mock(ApplicationEventPublisher.class),
                props,
                rbac,
                Clock.fixed(Instant.parse("2026-12-26T12:00:00Z"), ZoneOffset.UTC),
                mock(RegistryWriteProposalRepository.class),
                mock(MappingSource.class),
                pins);
        controller = new AdminEnginesController(
                store, mock(InspectorProperties.class), props, pins, mock(ProcessApiClient.class), env, registry);
    }

    /** The stored fields of a write: all record components but the per-write reason. */
    private static List<String> fields() {
        return Arrays.stream(EngineWriteRequest.class.getRecordComponents())
                .map(RecordComponent::getName)
                .filter(name -> !name.equals("reason"))
                .toList();
    }

    /** A distinct value for every field; only the validated ones are spelled out. */
    private static Map<String, Object> filled() {
        Map<String, Object> body = new LinkedHashMap<>();
        int n = 100;
        for (RecordComponent c : EngineWriteRequest.class.getRecordComponents()) {
            Class<?> type = c.getType();
            if (type == String.class) {
                body.put(c.getName(), "v-" + c.getName());
            } else if (type == Integer.class) {
                body.put(c.getName(), n++);
            } else if (type == EngineEnvironment.class) {
                body.put(c.getName(), "TEST");
            } else {
                throw new AssertionError("no sample value for " + c.getName() + " of type " + type);
            }
        }
        body.put("id", "orders");
        body.put("baseUrl", "https://93.184.216.34/service");
        body.put("telemetryUrlTemplate", "https://logs.example/?q={instanceId}");
        body.put("traceUrlTemplate", "https://traces.example/?q={instanceId}");
        body.put("authType", "custom-header");
        body.put("headerName", "X-Api-Key");
        body.put("reason", "round trip of every field");
        return body;
    }

    private EngineWriteRequest request(Map<String, Object> body) {
        return mapper.convertValue(body, EngineWriteRequest.class);
    }

    /** Only the write-request fields of a DTO or audit entry; a field it lacks shows as null. */
    private Map<String, Object> pick(Map<?, ?> from) {
        Map<String, Object> picked = new LinkedHashMap<>();
        fields().forEach(f -> picked.put(
                f, f.equals("environment") ? String.valueOf(from.get(f)).toUpperCase() : from.get(f)));
        return picked;
    }

    private Map<String, Object> pick(AdminEngineDto dto) {
        return pick(mapper.convertValue(dto, Map.class));
    }

    private static Map<String, Object> withoutReason(Map<String, Object> body) {
        Map<String, Object> stored = new LinkedHashMap<>(body);
        stored.remove("reason");
        return stored;
    }

    @Test
    void sendingBackWhatTheDtoReturnedChangesNothing() {
        AdminEngineDto added = controller.add(request(filled()), admin);
        assertThat(pick(added)).isEqualTo(withoutReason(filled()));

        Map<String, Object> resent = pick(added);
        resent.put("reason", "saving the form unchanged");
        AdminEngineDto edited = controller.edit("orders", request(resent), admin);

        assertThat(pick(edited)).isEqualTo(withoutReason(filled()));
        assertThat(edited.toString()).contains("v-headerSecretRef").doesNotContain(SECRET_VALUE);
    }

    @Test
    void theAuditPayloadShowsEveryFieldAndExactlyTheChangedOnes() {
        controller.add(request(filled()), admin);
        assertThat(pick((Map<?, ?>) auditPayloads.getFirst().get("after"))).isEqualTo(withoutReason(filled()));

        Map<String, Object> change = filled();
        change.put("name", "Orders EU");
        change.put("tenantId", null);
        change.put("readMs", 9999);
        controller.edit("orders", request(change), admin);

        Map<?, ?> before = (Map<?, ?>) auditPayloads.getLast().get("before");
        Map<?, ?> after = (Map<?, ?>) auditPayloads.getLast().get("after");
        assertThat(pick(before)).isEqualTo(withoutReason(filled()));
        assertThat(pick(after)).isEqualTo(withoutReason(change));
        // Nothing else may look changed: same keys, same spelling on both sides.
        assertThat(before.keySet().stream()
                        .filter(k -> !java.util.Objects.equals(before.get(k), after.get(k)))
                        .map(String::valueOf)
                        .toList())
                .containsExactlyInAnyOrder("name", "tenantId", "readMs");
        assertThat(after.keySet().stream().map(String::valueOf).toList())
                .containsExactlyInAnyOrderElementsOf(
                        before.keySet().stream().map(String::valueOf).toList());
    }
}
