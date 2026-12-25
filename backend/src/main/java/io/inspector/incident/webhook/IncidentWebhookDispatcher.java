package io.inspector.incident.webhook;

import io.inspector.incident.IncidentEpisodeRepository;
import io.inspector.incident.IncidentRepository;
import io.inspector.snapshot.AggregationSampledEvent;
import java.time.Clock;

/** Sends the ledger's unsent transitions to the incident webhook (P-71a). */
public class IncidentWebhookDispatcher {

    static final int BATCH_CAP = 20;

    IncidentWebhookDispatcher(
            IncidentWebhookConfig config,
            IncidentWebhookSender sender,
            IncidentEpisodeRepository episodes,
            IncidentRepository incidents,
            Clock clock) {}

    public void onAggregationSampled(AggregationSampledEvent event) {}

    void dispatch() {}
}
