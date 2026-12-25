package io.inspector.migration;

import io.inspector.client.GuardedCaller.CallPriority;
import io.inspector.client.MigrationDocument;
import io.inspector.client.ProcessApiClient;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.registry.EngineCapabilities;
import java.util.List;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * What the engine's own validator said about one migration document (#968, INSTANCE-MIGRATION.md
 * §2.1). Flowable 8.0+ has {@code POST /runtime/process-instances/{id}/validate-migration}; up to
 * 7.2 the route is absent (7.x answers 500 "No endpoint"), so the call is gated on the {@code
 * migrationValidation} capability and never probed.
 *
 * <p>Advisory only. The answer never changes {@code executable} and relaxes no rail; a validator
 * that does not answer leaves the static estimate standing with a note.
 *
 * @param available the engine version has the route
 * @param messages the validator's sentences, verbatim; empty = it reported nothing; {@code null} =
 *     not validated (no route, or the call failed)
 */
record EngineMigrationValidation(boolean available, List<String> messages) {

    private static final Logger log = LoggerFactory.getLogger(EngineMigrationValidation.class);

    /**
     * One read-lane call when the capability is set, none otherwise. Never retried, never audited
     * (side-effect-free on the engine). Any failure is logged and becomes "not validated".
     */
    static EngineMigrationValidation of(
            ProcessApiClient client,
            EngineCapabilities capabilities,
            EngineConfig engine,
            CallPriority priority,
            String instanceId,
            MigrationDocument document) {
        if (capabilities == null || !capabilities.migrationValidation()) {
            return new EngineMigrationValidation(false, null);
        }
        try {
            return new EngineMigrationValidation(
                    true, client.validateMigration(engine, priority, instanceId, document));
        } catch (RuntimeException e) {
            log.warn(
                    "validate-migration failed on engine {} for instance {}; the pre-check keeps the static"
                            + " estimate only: {}",
                    engine.id(),
                    instanceId,
                    e.toString());
            return new EngineMigrationValidation(true, null);
        }
    }

    boolean validated() {
        return messages != null;
    }

    /** The honesty banner that matches what really happened. */
    String banner() {
        if (validated()) {
            return MigrationPreview.BANNER_ENGINE_VALIDATED;
        }
        return available ? MigrationPreview.BANNER_ENGINE_VALIDATION_FAILED : MigrationPreview.BANNER;
    }
}
