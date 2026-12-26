package io.inspector.incident.webhook;

import io.inspector.incident.Incident;
import io.inspector.incident.IncidentEpisode;
import io.inspector.incident.IncidentEpisodeRepository;
import io.inspector.incident.IncidentRepository;
import io.inspector.incident.IncidentState;
import io.inspector.incident.webhook.IncidentWebhookEvent.Transition;
import io.inspector.incident.webhook.IncidentWebhookSender.Outcome;
import io.inspector.snapshot.AggregationSampledEvent;
import io.inspector.triage.ErrorGroupGrowth;
import io.inspector.triage.ErrorGroupGrowth.Grown;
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
import java.util.stream.Stream;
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
 * <p>One event is not a ledger transition: GREW (P-71c), once per acknowledgement of an error group
 * that grew past its acknowledged count. {@link ErrorGroupGrowth} finds it in stored state.
 *
 * <p>The marker is stamped only after the receiver answered 2xx, in the database (V30, V31): a restart
 * neither re-sends nor loses an event. Delivery is at-least-once: a crash between the answer and
 * the stamp re-sends the event with the same dedup key.
 *
 * <p>Bounds: the scan runs on its own virtual thread, never on the sampler's thread or in the
 * ledger transaction; one scan at a time (a cycle that arrives while one runs is skipped); the
 * first failed send ends the scan, and the event is tried again on the next cycle. A start or an
 * end older than 24 hours is given up.
 *
 * <p>Storm cap (P-71b): at most {@code inspector.incident-webhook.storm-cap-per-minute} single
 * opening events (OPEN, REGRESSED, REOPENED, GREW) per minute; what does not fit goes out as one
 * {@link IncidentWebhookDigest} per scan. RESOLVED is never digested (P-71d): a receiver that
 * pairs trigger and resolve gets every resolve as a single event, at most the cap per scan.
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

    /** Openings read per finder when the storm cap is on: the most one digest covers per kind. */
    static final int DIGEST_ROWS = 500;

    private final IncidentWebhookConfig config;
    private final IncidentWebhookSender sender;
    private final IncidentEpisodeRepository episodes;
    private final IncidentRepository incidents;
    private final ErrorGroupGrowth growth; // null = ledger transitions only
    private final Clock clock;
    private final int stormCap;
    private final Counter sentEvents;
    private final Counter failedEvents;
    private final AtomicBoolean running = new AtomicBoolean();

    // The storm window, in openings. Only the one running scan touches these (see `running`).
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

    /** Without the growth of acknowledged groups: ledger transitions only. */
    IncidentWebhookDispatcher(
            IncidentWebhookConfig config,
            IncidentWebhookSender sender,
            IncidentEpisodeRepository episodes,
            IncidentRepository incidents,
            Clock clock,
            MeterRegistry metrics,
            IncidentWebhookProperties properties) {
        this(config, sender, episodes, incidents, clock, metrics, properties, null);
    }

    @Autowired
    public IncidentWebhookDispatcher(
            IncidentWebhookConfig config,
            IncidentWebhookSender sender,
            IncidentEpisodeRepository episodes,
            IncidentRepository incidents,
            Clock clock,
            MeterRegistry metrics,
            IncidentWebhookProperties properties,
            ErrorGroupGrowth growth) {
        this.config = config;
        this.sender = sender;
        this.episodes = episodes;
        this.incidents = incidents;
        this.clock = clock;
        this.growth = growth;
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
        sent = sendAll(episodes.findWebhookEndUnsent(cutoff, budget), END, endStamp(now), now);
        if (sent < 0 || (budget -= sent) == 0) {
            return;
        }
        sendGrown(unannouncedGrowth(cutoff).stream().limit(budget).toList(), now);
    }

    private List<Grown> unannouncedGrowth(Instant cutoff) {
        return growth == null ? List.of() : growth.unannounced(cutoff);
    }

    /**
     * One scan under the storm cap (P-71b). The pending openings are read first. If they fit into
     * what is left of this minute's cap they go out as single events (starts, reopens, growth); if
     * not, ONE digest stands for all of them and the markers are set only after the digest was
     * sent. The minute starts with the first scan after the last one ended.
     *
     * <p>Then the resolves, always as single events (P-71d) and at most the cap per scan; the rest
     * follows on the next one. They wait when the openings failed, or when more openings are
     * pending than one scan reads: an episode is never resolved before its opening went out.
     */
    private void dispatchCapped(Instant now, Instant cutoff) {
        if (windowStart == null || !now.isBefore(windowStart.plus(STORM_WINDOW))) {
            windowStart = now;
            windowUsed = 0;
        }
        List<IncidentEpisode> starts = episodes.findWebhookStartUnsent(cutoff, DIGEST_ROWS);
        List<IncidentEpisode> reopens = episodes.findWebhookReopened(DIGEST_ROWS);
        List<Grown> grown = unannouncedGrowth(cutoff);
        List<IncidentEpisode> ends = episodes.findWebhookEndUnsent(cutoff, stormCap);
        boolean delivered = starts.size() + reopens.size() + grown.size() <= stormCap - windowUsed
                ? sendAll(starts, START, startStamp(now), now) >= 0
                        && sendAll(reopens, REOPEN, episodes::clearWebhookEndSent, now) >= 0
                        && sendGrown(grown, now)
                : sendDigest(starts, reopens, grown, now);
        if (delivered && starts.size() < DIGEST_ROWS) {
            sendAll(ends, END, endStamp(now), now);
        }
    }

    /** One digest for all of these openings; stamps them and returns true only if it was sent. */
    private boolean sendDigest(
            List<IncidentEpisode> starts, List<IncidentEpisode> reopens, List<Grown> grown, Instant now) {
        Map<Transition, Long> counts = new EnumMap<>(Transition.class);
        starts.forEach(episode -> counts.merge(START.apply(episode), 1L, Long::sum));
        reopens.forEach(episode -> counts.merge(Transition.REOPENED, 1L, Long::sum));
        grown.forEach(group -> counts.merge(Transition.GREW, 1L, Long::sum));
        List<IncidentEpisode> covered = new ArrayList<>(starts);
        covered.addAll(reopens);
        IncidentWebhookDigest digest = IncidentWebhookDigest.of(
                counts,
                Stream.concat(
                                covered.stream().map(IncidentEpisode::getIncidentId),
                                grown.stream().map(group -> group.incident().getId()))
                        .toList(),
                covered.stream().map(IncidentWebhookEvent::episodeKey).toList(),
                config.linkBaseUrl(),
                now);
        if (counted(sender.sendDigest(digest)) == Outcome.FAILED) {
            return false;
        }
        starts.forEach(episode -> episodes.markWebhookStartSent(episode.getId(), now));
        reopens.forEach(episode -> episodes.clearWebhookEndSent(episode.getId()));
        grown.forEach(group -> growth.markAnnounced(group, now));
        return true;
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

    /** Sends and stamps the grown acknowledgements in order; false once a send failed. */
    private boolean sendGrown(List<Grown> grown, Instant now) {
        for (Grown group : grown) {
            IncidentWebhookEvent event =
                    IncidentWebhookEvent.grew(group.incident(), group.ackId(), config.linkBaseUrl());
            if (counted(sender.send(event)) == Outcome.FAILED) {
                return false;
            }
            growth.markAnnounced(group, now);
            windowUsed++;
        }
        return true;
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
            Transition kind = transition.apply(episode);
            IncidentWebhookEvent event =
                    IncidentWebhookEvent.of(incident.get(), episode, kind, config.linkBaseUrl(), now);
            if (counted(sender.send(event)) == Outcome.FAILED) {
                return -1;
            }
            stamp.accept(episode.getId());
            sent++;
            if (kind != Transition.RESOLVED) {
                windowUsed++; // the cap counts openings; resolves have their own bound per scan
            }
        }
        return sent;
    }
}
