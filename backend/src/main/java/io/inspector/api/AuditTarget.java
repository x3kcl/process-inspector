package io.inspector.api;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.inspector.audit.AuditEntry;
import io.inspector.audit.AuditService;
import java.util.function.Predicate;

/**
 * What an audit row acted on, for display (#995). A configuration action is stored under the
 * {@link AuditService#CONFIG_ENGINE_ID} sentinel, so its real target is read from the stored payload
 * at read time; the row and its chain hash stay as written. {@code engineId} and {@code instanceId}
 * are set only when the target is one case, i.e. when it can be linked.
 */
public record AuditTarget(String label, String engineId, String instanceId) {

    private static final AuditTarget SETTINGS = words("Inspector settings");

    private static final AuditTarget OUT_OF_SCOPE = words("On an engine you cannot read");

    private static final ObjectMapper JSON = new ObjectMapper();

    /**
     * @param payloadVisible may the caller see this row's payload (R-AUD-03)? The access group comes
     *     from nowhere else, so it is named under the same gate.
     * @param canRead the read scope (R-SAFE-17), asked for the engine a configuration action names
     */
    static AuditTarget of(AuditEntry entry, boolean payloadVisible, Predicate<String> canRead) {
        if (!AuditService.CONFIG_ENGINE_ID.equals(entry.getEngineId())) {
            return ofEngineRow(entry.getEngineId(), entry.getInstanceId());
        }
        JsonNode payload = parse(entry.getPayload());
        String engineId = payload.path("engineId").asText("");
        if (!engineId.isEmpty()) {
            if (!canRead.test(engineId)) {
                return OUT_OF_SCOPE;
            }
            String definitionKey = payload.path("definitionKey").asText("");
            if (!definitionKey.isEmpty()) {
                return words("Definition " + definitionKey + " on " + engineId);
            }
            String instanceId = payload.path("instanceId").asText("");
            return instanceId.isEmpty() ? words("Engine " + engineId) : instance(engineId, instanceId);
        }
        String group = payload.path("group").asText("");
        return payloadVisible && !group.isEmpty() ? words("Access group " + group) : SETTINGS;
    }

    /** True when the payload names an engine the caller may not read: the payload must stay hidden too. */
    boolean outOfScope() {
        return this == OUT_OF_SCOPE;
    }

    private static AuditTarget ofEngineRow(String engineId, String instanceId) {
        if (instanceId == null || instanceId.isEmpty()) {
            return words(engineId);
        }
        // EngineRegistryStore writes the engine id into both coordinates: the target is the engine.
        return instanceId.equals(engineId) ? words("Engine " + engineId) : instance(engineId, instanceId);
    }

    private static AuditTarget instance(String engineId, String instanceId) {
        return new AuditTarget(engineId + ":" + instanceId, engineId, instanceId);
    }

    private static AuditTarget words(String label) {
        return new AuditTarget(label, null, null);
    }

    private static JsonNode parse(String payload) {
        try {
            return JSON.readTree(payload == null ? "" : payload);
        } catch (JsonProcessingException e) {
            return JSON.missingNode();
        }
    }
}
