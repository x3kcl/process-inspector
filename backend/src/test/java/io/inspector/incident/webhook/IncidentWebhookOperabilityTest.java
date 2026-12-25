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
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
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
 * receiver. The sent/failed counter, the storm cap per minute and the digest that replaces the
 * single events above it. Repositories and the sender are mocks, the clock is set by hand. The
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
    void oneMoreThanTheCapIsSentAsOneDigestAndEveryMarkerIsSetAfterItWasSent() {
        unsentStarts(episode(1, IncidentState.OPEN, 7), episode(2, IncidentState.REGRESSED, 8));
        reopened(episode(3, IncidentState.OPEN, 7));
        unsentEnds(episode(4, IncidentState.OPEN, 9));

        dispatcher(3).dispatch();

        verify(sender, never()).send(any());
        IncidentWebhookDigest digest = theOneDigest();
        assertThat(digest.transition()).isEqualTo("DIGEST");
        assertThat(digest.dedupKey()).isEqualTo("digest:2026-12-01T12:00:00Z");
        assertThat(digest.total()).isEqualTo(4);
        assertThat(digest.counts())
                .containsExactlyInAnyOrderEntriesOf(Map.of(
                        Transition.OPEN, 1L,
                        Transition.REGRESSED, 1L,
                        Transition.REOPENED, 1L,
                        Transition.RESOLVED, 1L));
        assertThat(digest.incidentIds()).containsExactly(7L, 8L, 9L);
        assertThat(digest.incidentCount()).isEqualTo(3);
        assertThat(digest.link()).isEqualTo("https://inspector.example.com/incidents");
        assertThat(digest.occurredAt()).isEqualTo("2026-12-01T12:00:00Z");
        InOrder order = inOrder(sender, episodes);
        order.verify(sender).sendDigest(any());
        order.verify(episodes).markWebhookStartSent(1L, T);
        order.verify(episodes).markWebhookStartSent(2L, T);
        order.verify(episodes).clearWebhookEndSent(3L);
        order.verify(episodes).markWebhookEndSent(4L, T);
        verifyNoInteractions(incidents); // a digest reads no incident row, so no message either
        assertThat(count("sent")).isEqualTo(1.0);
    }

    @Test
    void aFailedDigestLeavesEveryMarkerAsItWas() {
        unsentStarts(opens(1, 2));
        reopened(episode(3, IncidentState.OPEN, 103));
        unsentEnds(episode(4, IncidentState.OPEN, 104));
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
                Map.of(Transition.OPEN, 2L, Transition.RESOLVED, 1L), List.of(7L, 7L, 8L), null, T);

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
                        "link",
                        "occurredAt");
        assertThat(json.get("transition").asText()).isEqualTo("DIGEST");
        assertThat(json.get("total").asLong()).isEqualTo(3);
        assertThat(json.get("counts").toString())
                .isEqualTo("{\"OPEN\":2,\"REGRESSED\":0,\"RESOLVED\":1,\"REOPENED\":0}");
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
            IncidentWebhookDigest digest =
                    IncidentWebhookDigest.of(Map.of(Transition.OPEN, 2L), List.of(7L, 8L), "https://pi.example.com", T);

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
