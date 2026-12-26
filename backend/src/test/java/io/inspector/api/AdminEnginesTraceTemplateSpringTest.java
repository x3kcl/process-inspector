package io.inspector.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.reset;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.inspector.audit.AuditEntry;
import io.inspector.audit.AuditEntryRepository;
import io.inspector.registry.EngineRegistryRepository;
import io.inspector.registry.EngineRegistryRow;
import io.inspector.support.NoDbTestSupport;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.resttestclient.autoconfigure.AutoConfigureTestRestTemplate;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.ActiveProfiles;

/**
 * P-73b (#976), rung 3: an engine write carries the trace template next to the log template. It is
 * stored, echoed, audited before and after, and refused with a 400 when it is not a safe link.
 * Same context as {@link AdminEnginesApiSpringTest}.
 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {"inspector.registry.source=db", "inspector.registry.egress-allowlist=93.184.216.0/24,127.0.0.0/8"
        })
@ActiveProfiles("test")
@Import(NoDbTestSupport.class)
@AutoConfigureTestRestTemplate
class AdminEnginesTraceTemplateSpringTest {

    private static final String LOGS = "https://logs.example/?q={instanceId}&from={from}";
    private static final String TRACES = "https://traces.example/?q={instanceId}&to={to}";

    @Autowired
    org.springframework.boot.resttestclient.TestRestTemplate rest;

    @Autowired
    ObjectMapper mapper;

    @Autowired
    EngineRegistryRepository engines;

    @Autowired
    AuditEntryRepository auditEntries;

    private final List<EngineRegistryRow> saved = new CopyOnWriteArrayList<>();
    private final List<String> auditPayloads = new CopyOnWriteArrayList<>();

    @BeforeEach
    void setUp() {
        when(engines.existsById("orders")).thenReturn(false);
        doAnswer(inv -> {
                    saved.add(inv.getArgument(0));
                    return inv.getArgument(0);
                })
                .when(engines)
                .save(any());
        when(auditEntries.findTopByOrderBySeqDesc()).thenReturn(Optional.empty());
        doAnswer(inv -> {
                    auditPayloads.add(((AuditEntry) inv.getArgument(0)).getPayload());
                    return inv.getArgument(0);
                })
                .when(auditEntries)
                .saveAndFlush(any());
    }

    /** The mocks belong to the cached context: leave no stub behind for the next class. */
    @AfterEach
    void resetMocks() {
        reset(engines, auditEntries);
    }

    private ResponseEntity<String> write(HttpMethod method, String path, String logs, String traces) {
        Map<String, Object> body = Map.of(
                "id", "orders",
                "name", "Orders",
                "baseUrl", "https://93.184.216.34/flowable-rest/service",
                "environment", "TEST",
                "telemetryUrlTemplate", logs,
                "traceUrlTemplate", traces,
                "reason", "onboarding the orders engine");
        return rest.withBasicAuth("registry-admin", "dev").exchange(path, method, new HttpEntity<>(body), String.class);
    }

    @Test
    void addThenEditStoresEchoesAndAuditsBothTemplates() throws Exception {
        ResponseEntity<String> added = write(HttpMethod.POST, "/api/admin/engines", LOGS, TRACES);

        assertThat(added.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        JsonNode dto = mapper.readTree(added.getBody());
        assertThat(dto.path("traceUrlTemplate").asText()).isEqualTo(TRACES);
        assertThat(dto.path("telemetryUrlTemplate").asText()).isEqualTo(LOGS);

        when(engines.findByIdAndRemovedAtIsNull("orders")).thenReturn(Optional.of(saved.getLast()));
        auditPayloads.clear();
        ResponseEntity<String> edited = write(HttpMethod.PUT, "/api/admin/engines/orders", LOGS, TRACES + "&v=2");

        assertThat(edited.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(mapper.readTree(edited.getBody()).path("traceUrlTemplate").asText())
                .isEqualTo(TRACES + "&v=2");
        JsonNode payload = mapper.readTree(auditPayloads.getFirst());
        assertThat(payload.path("before").path("traceUrlTemplate").asText()).isEqualTo(TRACES);
        assertThat(payload.path("after").path("traceUrlTemplate").asText()).isEqualTo(TRACES + "&v=2");
        assertThat(payload.path("before").path("telemetryUrlTemplate").asText()).isEqualTo(LOGS);
        assertThat(payload.path("after").path("telemetryUrlTemplate").asText()).isEqualTo(LOGS);
    }

    @Test
    void anUnsafeTraceTemplateIsA400BeforeAnyAuditRowOrSave() {
        ResponseEntity<String> res = write(HttpMethod.POST, "/api/admin/engines", LOGS, "javascript:alert(1)");

        assertThat(res.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(res.getBody()).contains("trace-url-template");
        assertThat(saved).isEmpty();
        assertThat(auditPayloads).isEmpty();
    }
}
