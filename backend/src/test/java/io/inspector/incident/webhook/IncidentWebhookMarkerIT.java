package io.inspector.incident.webhook;

import static org.assertj.core.api.Assertions.assertThat;

import io.inspector.incident.Incident;
import io.inspector.incident.IncidentEpisode;
import io.inspector.incident.IncidentEpisodeRepository;
import io.inspector.incident.IncidentRepository;
import io.inspector.incident.IncidentState;
import io.inspector.triage.ErrorGroupAck;
import io.inspector.triage.ErrorGroupAckRepository;
import io.inspector.triage.ErrorGroupGrowth;
import io.inspector.triage.ErrorGroupGrowth.Grown;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;

/**
 * The incident webhook's sent-marker SQL against a REAL Postgres 16 (Testcontainers, pattern of
 * {@code LedgerNativeQueriesIT}): the three finders and the conditional marker updates on the V30
 * columns. The conditional update is what makes "one event per episode and transition" survive a
 * restart: the first stamp returns 1, every later one 0. No engine is needed.
 *
 * <p>Also proves the wiring of the {@code inspector.incident-webhook} block: the context boots
 * with the hook off, and a comma-separated allowlist binds to a list.
 */
@SpringBootTest(
        properties = {
            "ENGINE_A_PASSWORD=test",
            "inspector.snapshot.enabled=false",
            "inspector.incident-webhook.egress-allowlist=hooks.example.com,203.0.113.0/24",
            "inspector.incident-webhook.egress-ports=443,8443"
        })
@ActiveProfiles("it-actions")
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class IncidentWebhookMarkerIT {

    private static final Instant T0 = Instant.parse("2026-12-01T12:00:00Z");
    private static final Instant CUTOFF = T0.minusSeconds(86_400);

    private static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    static {
        POSTGRES.start();
    }

    @DynamicPropertySource
    static void datasource(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
    }

    @Autowired
    IncidentRepository incidents;

    @Autowired
    IncidentEpisodeRepository episodes;

    @Autowired
    JdbcTemplate jdbc;

    @Autowired
    IncidentWebhookProperties properties;

    @Autowired
    IncidentWebhookConfig config;

    @Autowired
    ErrorGroupAckRepository acks;

    @Autowired
    ErrorGroupGrowth growth;

    private long incidentId;

    @BeforeEach
    void emptyEpisodesAndOneIncident() {
        jdbc.update("DELETE FROM incident_episode");
        jdbc.update("DELETE FROM error_group_ack");
        incidentId = incidents
                .save(new Incident("it-" + UUID.randomUUID(), 1, null, "msg", "raw msg", T0, 1, false, "{}"))
                .getId();
    }

    private long episode(IncidentState startState, Instant startedAt) {
        return episodes.save(new IncidentEpisode(incidentId, startState, startedAt, 1))
                .getId();
    }

    private static List<Long> ids(List<IncidentEpisode> rows) {
        return rows.stream().map(IncidentEpisode::getId).toList();
    }

    @Test
    void theHookIsOffByDefaultAndTheAllowlistBindsFromACommaSeparatedValue() {
        assertThat(config.isEnabled()).isFalse();
        assertThat(properties.egressAllowlist()).containsExactly("hooks.example.com", "203.0.113.0/24");
        assertThat(properties.egressPorts()).containsExactlyInAnyOrder(443, 8443);
    }

    @Test
    void unsentStartsComeOldestFirstFromTheCutoffOnAndUpToTheLimit() {
        long tooOld = episode(IncidentState.OPEN, CUTOFF.minusSeconds(1));
        long atCutoff = episode(IncidentState.OPEN, CUTOFF);
        long newest = episode(IncidentState.REGRESSED, T0.minusSeconds(10));
        long middle = episode(IncidentState.OPEN, T0.minusSeconds(3600));
        long alreadySent = episode(IncidentState.OPEN, T0.minusSeconds(20));
        episodes.markWebhookStartSent(alreadySent, T0);

        assertThat(ids(episodes.findWebhookStartUnsent(CUTOFF, 10))).containsExactly(atCutoff, middle, newest);
        assertThat(ids(episodes.findWebhookStartUnsent(CUTOFF, 2))).containsExactly(atCutoff, middle);
        assertThat(ids(episodes.findWebhookStartUnsent(CUTOFF.minusSeconds(1), 10)))
                .containsExactly(tooOld, atCutoff, middle, newest);
    }

    @Test
    void theStartMarkerIsStampedOnceAndKeepsItsFirstValue() {
        long id = episode(IncidentState.OPEN, T0.minusSeconds(60));

        assertThat(episodes.markWebhookStartSent(id, T0)).isEqualTo(1);
        assertThat(episodes.markWebhookStartSent(id, T0.plusSeconds(5))).isEqualTo(0);

        assertThat(episodes.findById(id).orElseThrow().getWebhookStartSentAt()).isEqualTo(T0);
        assertThat(episodes.findById(id).orElseThrow().getWebhookEndSentAt()).isNull();
    }

    @Test
    void unsentEndsAreEndedEpisodesFromTheCutoffOnOldestFirst() {
        long live = episode(IncidentState.OPEN, T0.minusSeconds(900));
        long endedLater = episode(IncidentState.OPEN, T0.minusSeconds(800));
        long endedFirst = episode(IncidentState.REGRESSED, T0.minusSeconds(700));
        long endedLongAgo = episode(IncidentState.OPEN, CUTOFF.minusSeconds(7200));
        long endedAndSent = episode(IncidentState.OPEN, T0.minusSeconds(600));
        episodes.closeEpisode(endedLater, T0.minusSeconds(100), "alice", "fixed by a redeploy", null);
        episodes.closeEpisode(endedFirst, T0.minusSeconds(200), "alice", "fixed by a redeploy", null);
        episodes.closeEpisode(endedLongAgo, CUTOFF.minusSeconds(1), "alice", "fixed by a redeploy", null);
        episodes.closeEpisode(endedAndSent, T0.minusSeconds(50), "alice", "fixed by a redeploy", null);
        episodes.markWebhookEndSent(endedAndSent, T0);

        assertThat(ids(episodes.findWebhookEndUnsent(CUTOFF, 10))).containsExactly(endedFirst, endedLater);
        assertThat(ids(episodes.findWebhookEndUnsent(CUTOFF, 1))).containsExactly(endedFirst);
        assertThat(ids(episodes.findWebhookEndUnsent(CUTOFF, 10))).doesNotContain(live);
    }

    @Test
    void theEndMarkerIsStampedOnceAndLeavesTheStartMarkerAlone() {
        long id = episode(IncidentState.OPEN, T0.minusSeconds(60));
        episodes.closeEpisode(id, T0.minusSeconds(10), "alice", "fixed by a redeploy", null);

        assertThat(episodes.markWebhookEndSent(id, T0)).isEqualTo(1);
        assertThat(episodes.markWebhookEndSent(id, T0.plusSeconds(5))).isEqualTo(0);

        assertThat(episodes.findById(id).orElseThrow().getWebhookEndSentAt()).isEqualTo(T0);
        assertThat(episodes.findById(id).orElseThrow().getWebhookStartSentAt()).isNull();
    }

    @Test
    void aReopenedEpisodeIsFoundUntilItsEndMarkerIsClearedAndThenResolvesAsUnsentAgain() {
        long id = episode(IncidentState.OPEN, T0.minusSeconds(60));
        long neverAnnounced = episode(IncidentState.OPEN, T0.minusSeconds(50));
        episodes.closeEpisode(id, T0.minusSeconds(10), "alice", "fixed by a redeploy", null);
        episodes.markWebhookEndSent(id, T0);
        assertThat(episodes.findWebhookReopened(10)).isEmpty(); // resolved and announced: nothing to do
        assertThat(episodes.clearWebhookEndSent(id)).isEqualTo(0); // not live: the marker stays

        episodes.reopenEpisode(id);

        assertThat(ids(episodes.findWebhookReopened(10))).containsExactly(id).doesNotContain(neverAnnounced);
        assertThat(episodes.clearWebhookEndSent(id)).isEqualTo(1);
        assertThat(episodes.clearWebhookEndSent(id)).isEqualTo(0);
        assertThat(episodes.findWebhookReopened(10)).isEmpty();

        episodes.closeEpisode(id, T0.minusSeconds(5), "alice", "fixed by a redeploy", null);
        assertThat(ids(episodes.findWebhookEndUnsent(CUTOFF, 10))).containsExactly(id);
    }

    @Test
    void aResolveStampedAfterAReopenRacedItStillShowsUpAsReopened() {
        // RESOLVED went out, the human reopened before the stamp landed: the stamp must still land,
        // so that the next cycle tells the receiver the episode is live again.
        long id = episode(IncidentState.OPEN, T0.minusSeconds(60));
        episodes.closeEpisode(id, T0.minusSeconds(10), "alice", "fixed by a redeploy", null);
        episodes.reopenEpisode(id);

        assertThat(episodes.markWebhookEndSent(id, T0)).isEqualTo(1);

        assertThat(ids(episodes.findWebhookReopened(10))).containsExactly(id);
    }

    /* ---------- growth of an acknowledged group (V31, P-71c) ---------- */

    private static ErrorGroupAck ack(String signature, String engineId, long count) {
        return new ErrorGroupAck(
                signature,
                1,
                engineId,
                "orders",
                "alice",
                "known tax-service outage",
                null,
                T0.minusSeconds(60),
                null,
                count,
                3);
    }

    @Test
    void aGrownAcknowledgementIsAnnouncedOnceForAllItsRowsAndAgainOnlyAfterANewAcknowledgement() {
        String signature = "it-" + UUID.randomUUID();
        incidents.save(new Incident(signature, 1, null, "msg", "raw msg", T0, 13, false, "{}"));
        List<ErrorGroupAck> rows = acks.saveAll(List.of(ack(signature, "e1", 6), ack(signature, "e2", 4)));
        long ackId = rows.get(0).getId();

        List<Grown> grown = growth.unannounced(CUTOFF);
        assertThat(grown).extracting(Grown::ackId).containsExactly(ackId);
        growth.markAnnounced(grown.get(0), T0);
        growth.markAnnounced(grown.get(0), T0.plusSeconds(5)); // never moves

        assertThat(growth.unannounced(CUTOFF)).isEmpty();
        assertThat(acks.findAll())
                .extracting(ErrorGroupAck::getWebhookGrewSentAt)
                .containsExactly(T0, T0);

        // a re-acknowledge that failed its audit puts copies back: still announced
        List<ErrorGroupAck> stamped = acks.findAll();
        acks.deleteAll(stamped);
        acks.saveAll(stamped.stream().map(ErrorGroupAck::detachedCopy).toList());
        assertThat(growth.unannounced(CUTOFF)).isEmpty();

        // a new acknowledgement is announced on its own
        acks.deleteAll();
        long next = acks.save(ack(signature, "e1", 10)).getId();
        assertThat(growth.unannounced(CUTOFF)).extracting(Grown::ackId).containsExactly(next);
    }
}
