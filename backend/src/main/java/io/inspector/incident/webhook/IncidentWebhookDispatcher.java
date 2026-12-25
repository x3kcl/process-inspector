package io.inspector.incident.webhook;

import io.inspector.incident.Incident;
import io.inspector.incident.IncidentEpisode;
import io.inspector.incident.IncidentEpisodeRepository;
import io.inspector.incident.IncidentRepository;
import io.inspector.incident.IncidentState;
import io.inspector.incident.webhook.IncidentWebhookEvent.Transition;
import io.inspector.incident.webhook.IncidentWebhookSender.Outcome;
import io.inspector.snapshot.AggregationSampledEvent;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Function;
import java.util.function.LongConsumer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

/**
 * Sends the ledger's unsent transitions to the incident webhook (P-71a): one event per episode
 * and transition. It reads transitions as ROWS, not as calls: an episode without a start marker
 * (OPEN or REGRESSED), an ended episode without an end marker (RESOLVED), and a live episode that
 * still carries an end marker (REOPENED, a human undid the resolve). So the sampler's own
 * transitions and a human resolve or reopen are picked up alike on the next sampler cycle, and
 * {@code IncidentLedgerService} does not know this class exists.
 *
 * <p>The marker is stamped only after the receiver answered 2xx, in the database (V30): a restart
 * neither re-sends nor loses an event. Delivery is at-least-once: a crash between the answer and
 * the stamp re-sends the event with the same dedup key.
 *
 * <p>Bounds: the scan runs on its own virtual thread, never on the sampler's thread or in the
 * ledger transaction; one scan at a time (a cycle that arrives while one runs is skipped); at
 * most {@value #BATCH_CAP} events per scan; the first failed send ends the scan, and the event
 * is tried again on the next cycle. A start or an end older than 24 hours is given up.
 */
@Component
public class IncidentWebhookDispatcher {

    private static final Logger log = LoggerFactory.getLogger(IncidentWebhookDispatcher.class);

    static final int BATCH_CAP = 20;
    static final Duration MAX_AGE = Duration.ofHours(24);

    private final IncidentWebhookConfig config;
    private final IncidentWebhookSender sender;
    private final IncidentEpisodeRepository episodes;
    private final IncidentRepository incidents;
    private final Clock clock;
    private final AtomicBoolean running = new AtomicBoolean();

    IncidentWebhookDispatcher(
            IncidentWebhookConfig config,
            IncidentWebhookSender sender,
            IncidentEpisodeRepository episodes,
            IncidentRepository incidents,
            Clock clock) {
        this.config = config;
        this.sender = sender;
        this.episodes = episodes;
        this.incidents = incidents;
        this.clock = clock;
    }

    IncidentWebhookDispatcher(
            IncidentWebhookConfig config,
            IncidentWebhookSender sender,
            IncidentEpisodeRepository episodes,
            IncidentRepository incidents,
            Clock clock,
            MeterRegistry metrics,
            IncidentWebhookProperties properties) {
        this(config, sender, episodes, incidents, clock);
    }

    /**
     * Starts one scan on a virtual thread and returns at once. The one-scan-at-a-time decision is
     * taken HERE, on the sampler's thread, so a cycle that arrives while a scan still runs starts
     * no thread at all.
     */
    @EventListener
    public void onAggregationSampled(AggregationSampledEvent event) {
        if (!config.isEnabled() || !running.compareAndSet(false, true)) {
            return;
        }
        Thread.ofVirtual().name("incident-webhook").start(() -> {
            try {
                dispatch();
            } catch (RuntimeException e) {
                log.warn("INCIDENT_WEBHOOK_SCAN_FAILED error={}", e.getClass().getSimpleName());
            } finally {
                running.set(false);
            }
        });
    }

    /** One scan: starts, then reopens, then resolves, within one budget. */
    void dispatch() {
        if (!config.isEnabled()) {
            return;
        }
        Instant now = clock.instant();
        Instant cutoff = now.minus(MAX_AGE);
        int budget = BATCH_CAP;
        int sent = sendAll(
                episodes.findWebhookStartUnsent(cutoff, budget),
                episode -> episode.getStartState() == IncidentState.REGRESSED ? Transition.REGRESSED : Transition.OPEN,
                id -> episodes.markWebhookStartSent(id, now),
                now);
        if (sent < 0 || (budget -= sent) == 0) {
            return;
        }
        sent = sendAll(
                episodes.findWebhookReopened(budget),
                episode -> Transition.REOPENED,
                episodes::clearWebhookEndSent,
                now);
        if (sent < 0 || (budget -= sent) == 0) {
            return;
        }
        sendAll(
                episodes.findWebhookEndUnsent(cutoff, budget),
                episode -> Transition.RESOLVED,
                id -> episodes.markWebhookEndSent(id, now),
                now);
    }

    /** Sends in order and stamps each sent one; returns how many were sent, or -1 once a send failed. */
    private int sendAll(
            List<IncidentEpisode> rows,
            Function<IncidentEpisode, Transition> transition,
            LongConsumer stamp,
            Instant now) {
        int sent = 0;
        for (IncidentEpisode episode : rows) {
            Optional<Incident> incident = incidents.findById(episode.getIncidentId());
            if (incident.isEmpty()) {
                log.warn("INCIDENT_WEBHOOK_SKIPPED episode={}: its incident row is missing", episode.getId());
                continue;
            }
            IncidentWebhookEvent event = IncidentWebhookEvent.of(
                    incident.get(), episode, transition.apply(episode), config.linkBaseUrl(), now);
            if (sender.send(event) == Outcome.FAILED) {
                return -1;
            }
            stamp.accept(episode.getId());
            sent++;
        }
        return sent;
    }
}
