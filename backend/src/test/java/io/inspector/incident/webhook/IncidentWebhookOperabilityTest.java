package io.inspector.incident.webhook;

import static com.github.tomakehurst.wiremock.client.WireMock.aResponse;
import static com.github.tomakehurst.wiremock.client.WireMock.anyUrl;
import static com.github.tomakehurst.wiremock.client.WireMock.post;
import static com.github.tomakehurst.wiremock.client.WireMock.postRequestedFor;
import static com.github.tomakehurst.wiremock.core.WireMockConfiguration.options;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.only;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.github.tomakehurst.wiremock.WireMockServer;
import com.github.tomakehurst.wiremock.verification.LoggedRequest;
import io.inspector.incident.Incident;
import io.inspector.incident.IncidentEpisode;
import io.inspector.incident.IncidentEpisodeRepository;
import io.inspector.incident.IncidentRepository;
import io.inspector.incident.IncidentState;
import io.inspector.incident.webhook.IncidentWebhookEvent.Transition;
import io.inspector.incident.webhook.IncidentWebhookSender.Outcome;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Tag;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.LongStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;

/**
 * Rung 1 (unit-test-patterns), P-71b: what an operator can see and what a storm costs the
 * receiver. The sent/failed counter, the storm cap per minute, the digest that replaces the
 * single opening events above it and the resolves that never go into it (P-71d). Repositories and the sender are mocks, the clock is set by hand. The
 * last test is rung 2: the digest on the wire.
 */
class IncidentWebhookOperabilityTest {

    private static final String COUNTER = "incident_webhook_events_total";
    private static final Instant T = Instant.parse("2026-12-01T12:00:00Z");
    private static final String RAW_MESSAGE = "Order <N> failed";

    private final IncidentWebhookConfig config = mock(IncidentWebhookConfig.class);
    private final IncidentWebhookSender sender = mock(IncidentWebhookSender.class);
    private final IncidentEpisodeRepository episodes = mock(IncidentEpisodeRepository.class);
    private final IncidentRepository incidents = mock(IncidentRepository.class);
    private final Clock clock = mock(Clock.class);
    private final AtomicReference<Instant> now = new AtomicReference<>(T);
    private final SimpleMeterRegistry registry = new SimpleMeterRegistry();

    @BeforeEach
    void enabledHookAndAReceiverThatAnswers() {
        when(clock.instant()).thenAnswer(call -> now.get());
        when(config.isEnabled()).thenReturn(true);
        when(config.linkBaseUrl()).thenReturn("https://inspector.example.com/");
        when(sender.send(any())).thenReturn(Outcome.SENT);
        when(sender.sendDigest(any())).thenReturn(Outcome.SENT);
        when(incidents.findById(anyLong())).thenAnswer(call -> {
            Incident incident = mock(Incident.class);
            when(incident.getId()).thenReturn(call.getArgument(0));
            when(incident.getState()).thenReturn(IncidentState.OPEN);
            when(incident.getNormalizedMessage()).thenReturn(RAW_MESSAGE);
            when(incident.getCountsByEngine()).thenReturn("{\"engine-a\":{\"order:v3\":4}}");
            return Optional.of(incident);
        });
    }

    private IncidentWebhookDispatcher dispatcher(int stormCapPerMinute) {
        return new IncidentWebhookDispatcher(
                config,
                sender,
                episodes,
                incidents,
                clock,
                registry,
                new IncidentWebhookProperties(null, null, null, null, null, stormCapPerMinute));
    }

    private static IncidentEpisode episode(long id, IncidentState startState, long incidentId) {
        IncidentEpisode episode = mock(IncidentEpisode.class);
        when(episode.getId()).thenReturn(id);
        when(episode.getIncidentId()).thenReturn(incidentId);
        when(episode.getStartState()).thenReturn(startState);
        when(episode.getStartedAt()).thenReturn(T.minusSeconds(600));
        when(episode.getEndedAt()).thenReturn(T.minusSeconds(60));
        return episode;
    }

    private static IncidentEpisode[] opens(long firstId, int count) {
        return LongStream.range(firstId, firstId + count)
                .mapToObj(id -> episode(id, IncidentState.OPEN, 100 + id))
                .toArray(IncidentEpisode[]::new);
    }

    private void unsentStarts(IncidentEpisode... rows) {
        when(episodes.findWebhookStartUnsent(any(), anyInt())).thenReturn(List.of(rows));
    }

    private void unsentEnds(IncidentEpisode... rows) {
        when(episodes.findWebhookEndUnsent(any(), anyInt())).thenReturn(List.of(rows));
    }

    private void reopened(IncidentEpisode... rows) {
        when(episodes.findWebhookReopened(anyInt())).thenReturn(List.of(rows));
    }

    /** The counter's value for one result, or -1 while that series does not exist. */
    private double count(String result) {
        Counter counter = registry.find(COUNTER).tag("result", result).counter();
        return counter == null ? -1 : counter.count();
    }

    private IncidentWebhookDigest theOneDigest() {
        ArgumentCaptor<IncidentWebhookDigest> digest = ArgumentCaptor.forClass(IncidentWebhookDigest.class);
        verify(sender, times(1)).sendDigest(digest.capture());
        return digest.getValue();
    }

    /* ---------- counter ---------- */

    @Test
    void bothSeriesExistAtZeroBeforeAnythingWasSentAndCarryOnlyTheResultTag() {
        dispatcher(3);

        assertThat(count("sent")).isEqualTo(0.0);
        assertThat(count("failed")).isEqualTo(0.0);
        List<List<String>> tagKeys = new ArrayList<>();
        registry.find(COUNTER)
                .counters()
                .forEach(counter -> tagKeys.add(
                        counter.getId().getTags().stream().map(Tag::getKey).toList()));
        assertThat(tagKeys).containsExactly(List.of("result"), List.of("result"));
    }

    @Test
    void aSentEventMovesSentByExactlyOne() {
        unsentStarts(opens(1, 1));

        dispatcher(3).dispatch();

        assertThat(count("sent")).isEqualTo(1.0);
        assertThat(count("failed")).isEqualTo(0.0);
    }

    @Test
    void aFailedEventMovesFailedByExactlyOne() {
        unsentStarts(opens(1, 2));
        when(sender.send(any())).thenReturn(Outcome.FAILED);

        dispatcher(3).dispatch();

        assertThat(count("failed")).isEqualTo(1.0); // the first failure ends the run
        assertThat(count("sent")).isEqualTo(0.0);
    }

    /* ---------- storm cap and digest ---------- */

    @Test
    void exactlyTheCapIsStillSentAsSingleEvents() {
        unsentStarts(opens(1, 2));
        unsentEnds(episode(9, IncidentState.OPEN, 109));

        dispatcher(3).dispatch();

        verify(sender, times(3)).send(any());
        verify(sender, never()).sendDigest(any());
        verify(episodes, times(2)).markWebhookStartSent(anyLong(), any());
        verify(episodes).markWebhookEndSent(9L, T);
        assertThat(count("sent")).isEqualTo(3.0);
    }

    @Test
    void oneMoreOpeningThanTheCapIsSentAsOneDigestAndTheResolveFollowsAsASingleEvent() {
        unsentStarts(episode(1, IncidentState.OPEN, 7), episode(2, IncidentState.REGRESSED, 8));
        reopened(episode(3, IncidentState.OPEN, 7), episode(5, IncidentState.OPEN, 10));
        unsentEnds(episode(4, IncidentState.OPEN, 9));

        dispatcher(3).dispatch();

        IncidentWebhookDigest digest = theOneDigest();
        assertThat(digest.transition()).isEqualTo("DIGEST");
        assertThat(digest.dedupKey()).isEqualTo("digest:2026-12-01T12:00:00Z");
        assertThat(digest.total()).isEqualTo(4);
        assertThat(digest.counts().get(Transition.OPEN)).isEqualTo(1L);
        assertThat(digest.counts().get(Transition.REGRESSED)).isEqualTo(1L);
        assertThat(digest.counts().get(Transition.REOPENED)).isEqualTo(2L);
        assertThat(digest.counts().get(Transition.RESOLVED)).isEqualTo(0L);
        assertThat(digest.incidentIds()).containsExactly(7L, 8L, 10L);
        assertThat(digest.incidentCount()).isEqualTo(3);
        assertThat(digest.episodeKeys()).containsExactly("7:1", "8:2", "7:3", "10:5");
        assertThat(digest.episodeKeysOmitted()).isEqualTo(0);
        assertThat(digest.link()).isEqualTo("https://inspector.example.com/incidents");
        assertThat(digest.occurredAt()).isEqualTo("2026-12-01T12:00:00Z");
        InOrder order = inOrder(sender, episodes);
        order.verify(sender).sendDigest(any());
        order.verify(episodes).markWebhookStartSent(1L, T);
        order.verify(episodes).markWebhookStartSent(2L, T);
        order.verify(episodes).clearWebhookEndSent(3L);
        order.verify(episodes).clearWebhookEndSent(5L);
        order.verify(sender).send(argThat(event -> event.dedupKey().equals("9:4:RESOLVED")));
        order.verify(episodes).markWebhookEndSent(4L, T);
        verify(sender, times(1)).send(any());
        verify(incidents, only()).findById(9L); // the digest itself reads no incident row, so no message
        assertThat(count("sent")).isEqualTo(2.0);
    }

    @Test
    void aReceiverThatSawTheOpeningOnlyInTheDigestCanMatchTheLaterResolveByItsEpisodeKey() {
        IncidentEpisode stormed = episode(2, IncidentState.OPEN, 8);
        unsentStarts(episode(1, IncidentState.OPEN, 7), stormed);
        IncidentWebhookDispatcher dispatcher = dispatcher(1);
        dispatcher.dispatch();
        unsentStarts();
        unsentEnds(stormed);

        now.set(T.plusSeconds(30)); // the same minute: a resolve does not wait for the next one
        dispatcher.dispatch();

        ArgumentCaptor<IncidentWebhookEvent> resolved = ArgumentCaptor.forClass(IncidentWebhookEvent.class);
        verify(sender, times(1)).send(resolved.capture());
        String key = resolved.getValue().dedupKey();
        assertThat(key).isEqualTo("8:2:RESOLVED");
        assertThat(theOneDigest().episodeKeys()).contains(key.substring(0, key.lastIndexOf(':')));
    }

    @Test
    void aMassResolveIsNeverDigestedAndSendsAtMostTheCapPerCycle() {
        List<IncidentEpisode> pending = new ArrayList<>(List.of(opens(1, 5)));
        when(episodes.findWebhookEndUnsent(any(), anyInt()))
                .thenAnswer(call ->
                        pending.stream().limit(call.<Integer>getArgument(1)).toList());
        when(episodes.markWebhookEndSent(anyLong(), any())).thenAnswer(call -> {
            pending.removeIf(episode -> episode.getId().equals(call.<Long>getArgument(0)));
            return 1;
        });
        IncidentWebhookDispatcher dispatcher = dispatcher(3);

        dispatcher.dispatch();
        verify(sender, times(3)).send(any());
        verify(episodes).markWebhookEndSent(3L, T);
        verify(episodes, never()).markWebhookEndSent(4L, T);

        dispatcher.dispatch(); // the next cycle takes the rest
        verify(sender, times(5)).send(any());
        verify(episodes).markWebhookEndSent(5L, T);
        verify(sender, never()).sendDigest(any());
    }

    @Test
    void resolvesDoNotUseUpTheCapOfTheOpenings() {
        IncidentWebhookDispatcher dispatcher = dispatcher(2);
        unsentEnds(opens(1, 2));
        dispatcher.dispatch();
        unsentEnds();
        unsentStarts(opens(3, 2));

        dispatcher.dispatch(); // the same minute

        verify(sender, times(4)).send(any());
        verify(sender, never()).sendDigest(any());
        verify(episodes).markWebhookStartSent(4L, T);
    }

    @Test
    void resolvesWaitWhileMoreOpeningsArePendingThanOneDigestCovers() {
        // the episode's own opening may be among the openings that were not read
        unsentStarts(opens(1, IncidentWebhookDispatcher.DIGEST_ROWS));
        unsentEnds(episode(9999, IncidentState.OPEN, 9999));

        dispatcher(3).dispatch();

        assertThat(theOneDigest().total()).isEqualTo(IncidentWebhookDispatcher.DIGEST_ROWS);
        verify(sender, never()).send(any());
        verify(episodes, never()).markWebhookEndSent(anyLong(), any());
    }

    @Test
    void aFailedDigestLeavesEveryMarkerAsItWas() {
        unsentStarts(opens(1, 3));
        reopened(episode(4, IncidentState.OPEN, 104));
        unsentEnds(episode(5, IncidentState.OPEN, 105));
        when(sender.sendDigest(any())).thenReturn(Outcome.FAILED);

        dispatcher(3).dispatch();

        theOneDigest();
        verify(sender, never()).send(any());
        verify(episodes, never()).markWebhookStartSent(anyLong(), any());
        verify(episodes, never()).markWebhookEndSent(anyLong(), any());
        verify(episodes, never()).clearWebhookEndSent(anyLong());
        assertThat(count("failed")).isEqualTo(1.0);
        assertThat(count("sent")).isEqualTo(0.0);
    }

    @Test
    void theDigestCarriesAHundredEpisodeKeysAndSaysHowManyItLeftOut() {
        unsentStarts(opens(1, 100));
        dispatcher(3).dispatch();
        unsentStarts(opens(1, 101));
        dispatcher(3).dispatch();

        ArgumentCaptor<IncidentWebhookDigest> digests = ArgumentCaptor.forClass(IncidentWebhookDigest.class);
        verify(sender, times(2)).sendDigest(digests.capture());
        IncidentWebhookDigest atTheBound = digests.getAllValues().get(0);
        assertThat(atTheBound.episodeKeys()).hasSize(100).endsWith("200:100");
        assertThat(atTheBound.episodeKeysOmitted()).isEqualTo(0);
        IncidentWebhookDigest above = digests.getAllValues().get(1);
        assertThat(above.episodeKeys()).hasSize(100).endsWith("200:100");
        assertThat(above.episodeKeysOmitted()).isEqualTo(1);
        assertThat(above.total()).isEqualTo(101);
    }

    @Test
    void theDigestNamesAtMostTenIncidentsAndCountsAll() {
        unsentStarts(opens(1, 12));

        dispatcher(3).dispatch();

        IncidentWebhookDigest digest = theOneDigest();
        assertThat(digest.incidentIds()).containsExactly(101L, 102L, 103L, 104L, 105L, 106L, 107L, 108L, 109L, 110L);
        assertThat(digest.incidentCount()).isEqualTo(12);
        assertThat(digest.total()).isEqualTo(12);
        verify(episodes, times(12)).markWebhookStartSent(anyLong(), any());
    }

    @Test
    void theCapCountsPerMinuteOfTheInjectedClock() {
        List<IncidentEpisode> first = List.of(opens(1, 2));
        List<IncidentEpisode> second = List.of(opens(3, 1));
        List<IncidentEpisode> third = List.of(opens(4, 1));
        when(episodes.findWebhookStartUnsent(any(), anyInt()))
                .thenReturn(first)
                .thenReturn(second)
                .thenReturn(third);
        IncidentWebhookDispatcher dispatcher = dispatcher(2);

        dispatcher.dispatch(); // t: the cap of 2 is used up
        verify(sender, times(2)).send(any());
        verify(sender, never()).sendDigest(any());

        now.set(T.plusSeconds(59)); // same minute: a third event is over the cap
        dispatcher.dispatch();
        verify(sender, times(2)).send(any());
        assertThat(theOneDigest().total()).isEqualTo(1);
        verify(episodes).markWebhookStartSent(3L, T.plusSeconds(59));

        now.set(T.plusSeconds(60)); // a new minute: single events again
        dispatcher.dispatch();
        verify(sender, times(3)).send(any());
        verify(sender, times(1)).sendDigest(any());
        verify(episodes).markWebhookStartSent(4L, T.plusSeconds(60));
    }

    @Test
    void aCapOfZeroTurnsTheDigestOff() {
        unsentStarts(opens(1, IncidentWebhookDispatcher.BATCH_CAP));
        unsentEnds(episode(99, IncidentState.OPEN, 199));

        dispatcher(0).dispatch();

        verify(sender, times(IncidentWebhookDispatcher.BATCH_CAP)).send(any());
        verify(sender, never()).sendDigest(any());
        assertThat(count("sent")).isEqualTo((double) IncidentWebhookDispatcher.BATCH_CAP);
    }

    @Test
    void theCapDefaultsToTwenty() {
        assertThat(new IncidentWebhookProperties(null, null, null, null, null).stormCapPerMinute())
                .isEqualTo(20);
    }

    /* ---------- the digest payload ---------- */

    @Test
    void theDigestPayloadIsAWhitelist() throws Exception {
        IncidentWebhookDigest digest = IncidentWebhookDigest.of(
                Map.of(Transition.OPEN, 2L, Transition.REOPENED, 1L),
                List.of(7L, 7L, 8L),
                List.of("7:1", "7:3", "8:2"),
                null,
                T);

        JsonNode json = new ObjectMapper().readTree(digest.toJson());

        List<String> fields = new ArrayList<>();
        json.fieldNames().forEachRemaining(fields::add);
        assertThat(fields)
                .containsExactlyInAnyOrder(
                        "dedupKey",
                        "transition",
                        "total",
                        "counts",
                        "incidentCount",
                        "incidentIds",
                        "episodeKeys",
                        "episodeKeysOmitted",
                        "link",
                        "occurredAt");
        assertThat(json.get("transition").asText()).isEqualTo("DIGEST");
        assertThat(json.get("total").asLong()).isEqualTo(3);
        assertThat(json.get("counts").get("OPEN").asLong()).isEqualTo(2);
        assertThat(json.get("counts").get("REGRESSED").asLong()).isEqualTo(0);
        assertThat(json.get("counts").get("RESOLVED").asLong()).isEqualTo(0);
        assertThat(json.get("counts").get("REOPENED").asLong()).isEqualTo(1);
        assertThat(json.get("episodeKeys").toString()).isEqualTo("[\"7:1\",\"7:3\",\"8:2\"]");
        assertThat(json.get("episodeKeysOmitted").asLong()).isEqualTo(0);
        assertThat(json.get("incidentIds").toString()).isEqualTo("[7,8]");
        assertThat(json.get("incidentCount").asLong()).isEqualTo(2);
        assertThat(json.get("link").isNull()).isTrue();
    }

    /* ---------- rung 2: the digest on the wire ---------- */

    @Test
    void aDigestIsPostedSignedLikeAnEvent() {
        WireMockServer receiver = new WireMockServer(options().dynamicPort());
        receiver.start();
        try {
            receiver.stubFor(post(anyUrl()).willReturn(aResponse().withStatus(204)));
            IncidentWebhookSigner signer =
                    new IncidentWebhookSigner("test-secret-do-not-use".getBytes(StandardCharsets.UTF_8));
            IncidentWebhookSender real = new IncidentWebhookSender(
                    () -> Optional.of(URI.create("http://localhost:" + receiver.port() + "/hook")),
                    signer,
                    Clock.fixed(T, ZoneOffset.UTC),
                    Duration.ofSeconds(3));
            IncidentWebhookDigest digest = IncidentWebhookDigest.of(
                    Map.of(Transition.OPEN, 2L), List.of(7L, 8L), List.of("7:1", "8:2"), "https://pi.example.com", T);

            Outcome outcome = real.sendDigest(digest);

            assertThat(outcome).isEqualTo(Outcome.SENT);
            List<LoggedRequest> requests = receiver.findAll(postRequestedFor(anyUrl()));
            assertThat(requests).hasSize(1);
            String timestamp = Long.toString(T.getEpochSecond());
            assertThat(requests.get(0).getBody()).isEqualTo(digest.toJson());
            assertThat(requests.get(0).getHeader(IncidentWebhookSigner.TIMESTAMP_HEADER))
                    .isEqualTo(timestamp);
            assertThat(requests.get(0).getHeader(IncidentWebhookSigner.SIGNATURE_HEADER))
                    .isEqualTo(signer.signature(timestamp, digest.toJson()));
        } finally {
            receiver.stop();
        }
    }
}
