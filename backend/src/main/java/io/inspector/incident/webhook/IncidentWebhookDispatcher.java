package io.inspector.incident.webhook;

import io.inspector.incident.Incident;
import io.inspector.incident.IncidentEpisode;
import io.inspector.incident.IncidentEpisodeRepository;
import io.inspector.incident.IncidentRepository;
import io.inspector.incident.IncidentState;
import io.inspector.incident.webhook.IncidentWebhookEvent.Transition;
import io.inspector.incident.webhook.IncidentWebhookSender.Outcome;
import io.inspector.snapshot.AggregationSampledEvent;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Function;
import java.util.function.LongConsumer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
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
 * ledger transaction; one scan at a time (a cycle that arrives while one runs is skipped); the
 * first failed send ends the scan, and the event is tried again on the next cycle. A start or an
 * end older than 24 hours is given up.
 *
 * <p>Storm cap (P-71b): at most {@code inspector.incident-webhook.storm-cap-per-minute} single
 * events per minute; what does not fit goes out as one {@link IncidentWebhookDigest} per scan.
 * With the cap at 0 there is no digest and a scan sends at most {@value #BATCH_CAP} events.
 * Every delivery result is counted in {@value #METRIC} (tag {@code result}: sent or failed).
 */
@Component
public class IncidentWebhookDispatcher {

    private static final Logger log = LoggerFactory.getLogger(IncidentWebhookDispatcher.class);

    static final int BATCH_CAP = 20;
    static final Duration MAX_AGE = Duration.ofHours(24);
    static final String METRIC = "incident_webhook_events_total";
    static final Duration STORM_WINDOW = Duration.ofMinutes(1);

    /** Rows read per finder when the storm cap is on: the most one digest covers per kind. */
    static final int DIGEST_ROWS = 500;

    private final IncidentWebhookConfig config;
    private final IncidentWebhookSender sender;
    private final IncidentEpisodeRepository episodes;
    private final IncidentRepository incidents;
    private final Clock clock;
    private final int stormCap;
    private final Counter sentEvents;
    private final Counter failedEvents;
    private final AtomicBoolean running = new AtomicBoolean();

    // The storm window. Only the one running scan touches these (see `running`).
    private Instant windowStart;
    private int windowUsed;

    /** Without a storm cap and with a throwaway registry: the P-71a behaviour. */
    IncidentWebhookDispatcher(
            IncidentWebhookConfig config,
            IncidentWebhookSender sender,
            IncidentEpisodeRepository episodes,
            IncidentRepository incidents,
            Clock clock) {
        this(
                config,
                sender,
                episodes,
                incidents,
                clock,
                new SimpleMeterRegistry(),
                new IncidentWebhookProperties(null, null, null, null, null, 0));
    }

    @Autowired
    public IncidentWebhookDispatcher(
            IncidentWebhookConfig config,
            IncidentWebhookSender sender,
            IncidentEpisodeRepository episodes,
            IncidentRepository incidents,
            Clock clock,
            MeterRegistry metrics,
            IncidentWebhookProperties properties) {
        this.config = config;
        this.sender = sender;
        this.episodes = episodes;
        this.incidents = incidents;
        this.clock = clock;
        this.stormCap = properties.stormCapPerMinute();
        this.sentEvents = counter(metrics, "sent");
        this.failedEvents = counter(metrics, "failed");
    }

    private static Counter counter(MeterRegistry metrics, String result) {
        return Counter.builder(METRIC)
                .description("Incident webhook events (single or digest) by delivery result")
                .tag("result", result)
                .register(metrics);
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

    /** One scan: with a storm cap {@link #dispatchCapped}, without one the P-71a budget per scan. */
    void dispatch() {
        if (!config.isEnabled()) {
            return;
        }
        Instant now = clock.instant();
        Instant cutoff = now.minus(MAX_AGE);
        if (stormCap > 0) {
            dispatchCapped(now, cutoff);
            return;
        }
        int budget = BATCH_CAP;
        int sent = sendAll(episodes.findWebhookStartUnsent(cutoff, budget), START, startStamp(now), now);
        if (sent < 0 || (budget -= sent) == 0) {
            return;
        }
        sent = sendAll(episodes.findWebhookReopened(budget), REOPEN, episodes::clearWebhookEndSent, now);
        if (sent < 0 || (budget -= sent) == 0) {
            return;
        }
        sendAll(episodes.findWebhookEndUnsent(cutoff, budget), END, endStamp(now), now);
    }

    /**
     * One scan under the storm cap (P-71b). Everything pending is read first. If it fits into
     * what is left of this minute's cap it goes out as single events (starts, reopens, resolves);
     * if not, ONE digest stands for all of it and the markers are set only after the digest was
     * sent. The minute starts with the first scan after the last one ended.
     */
    private void dispatchCapped(Instant now, Instant cutoff) {
        if (windowStart == null || !now.isBefore(windowStart.plus(STORM_WINDOW))) {
            windowStart = now;
            windowUsed = 0;
        }
        List<IncidentEpisode> starts = episodes.findWebhookStartUnsent(cutoff, DIGEST_ROWS);
        List<IncidentEpisode> reopens = episodes.findWebhookReopened(DIGEST_ROWS);
        List<IncidentEpisode> ends = episodes.findWebhookEndUnsent(cutoff, DIGEST_ROWS);
        int pending = starts.size() + reopens.size() + ends.size();
        if (pending == 0) {
            return;
        }
        if (pending <= stormCap - windowUsed) {
            if (sendAll(starts, START, startStamp(now), now) >= 0
                    && sendAll(reopens, REOPEN, episodes::clearWebhookEndSent, now) >= 0) {
                sendAll(ends, END, endStamp(now), now);
            }
            return;
        }
        Map<Transition, Long> counts = new EnumMap<>(Transition.class);
        List<Long> incidentIds = new ArrayList<>(pending);
        for (IncidentEpisode episode : starts) {
            counts.merge(START.apply(episode), 1L, Long::sum);
            incidentIds.add(episode.getIncidentId());
        }
        for (IncidentEpisode episode : reopens) {
            counts.merge(Transition.REOPENED, 1L, Long::sum);
            incidentIds.add(episode.getIncidentId());
        }
        for (IncidentEpisode episode : ends) {
            counts.merge(Transition.RESOLVED, 1L, Long::sum);
            incidentIds.add(episode.getIncidentId());
        }
        IncidentWebhookDigest digest =
                IncidentWebhookDigest.of(counts, incidentIds, List.of(), config.linkBaseUrl(), now);
        if (counted(sender.sendDigest(digest)) == Outcome.FAILED) {
            return;
        }
        starts.forEach(episode -> episodes.markWebhookStartSent(episode.getId(), now));
        reopens.forEach(episode -> episodes.clearWebhookEndSent(episode.getId()));
        ends.forEach(episode -> episodes.markWebhookEndSent(episode.getId(), now));
    }

    private static final Function<IncidentEpisode, Transition> START =
            episode -> episode.getStartState() == IncidentState.REGRESSED ? Transition.REGRESSED : Transition.OPEN;
    private static final Function<IncidentEpisode, Transition> REOPEN = episode -> Transition.REOPENED;
    private static final Function<IncidentEpisode, Transition> END = episode -> Transition.RESOLVED;

    private LongConsumer startStamp(Instant now) {
        return id -> episodes.markWebhookStartSent(id, now);
    }

    private LongConsumer endStamp(Instant now) {
        return id -> episodes.markWebhookEndSent(id, now);
    }

    /** Counts one delivery result ({@value #METRIC}) and hands it back. */
    private Outcome counted(Outcome outcome) {
        (outcome == Outcome.SENT ? sentEvents : failedEvents).increment();
        return outcome;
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
            if (counted(sender.send(event)) == Outcome.FAILED) {
                return -1;
            }
            stamp.accept(episode.getId());
            sent++;
            windowUsed++;
        }
        return sent;
    }
}
