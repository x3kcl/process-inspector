package io.inspector.metrics;

import io.inspector.incident.IncidentEpisodeRepository;
import io.inspector.incident.IncidentRepository;
import io.inspector.registry.EngineRegistry;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Duration;

/** Stub (P-70): the gauges are not exported yet. */
public class FleetGauges {

    /** A health result older than this is not exported as a current lane count. */
    static final Duration STALE_AFTER = Duration.ofMinutes(2);

    public FleetGauges(
            EngineRegistry registry,
            IncidentRepository incidents,
            IncidentEpisodeRepository episodes,
            Clock clock,
            MeterRegistry metrics) {}

    public void refresh() {}
}
