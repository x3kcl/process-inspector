package io.inspector.incident.webhook;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.timeout;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import io.inspector.incident.Incident;
import io.inspector.incident.IncidentEpisode;
import io.inspector.incident.IncidentEpisodeRepository;
import io.inspector.incident.IncidentRepository;
import io.inspector.incident.IncidentState;
import io.inspector.incident.webhook.IncidentWebhookEvent.Transition;
import io.inspector.incident.webhook.IncidentWebhookSender.Outcome;
import io.inspector.snapshot.AggregationSampledEvent;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.stream.LongStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.ArgumentMatcher;
import org.mockito.InOrder;

/**
 * Rung 1 (unit-test-patterns): which events the dispatcher sends, in which order, and when it
 * stamps a marker. Repositories and the sender are mocks; the SQL behind the finders and the
 * conditional marker updates is {@code IncidentWebhookMarkerIT}.
 */
class IncidentWebhookDispatcherTest {

    private static final Instant NOW = Instant.parse("2026-12-01T12:00:00Z");
    private static final Instant CUTOFF = NOW.minus(Duration.ofHours(24));
    private static final long INCIDENT_ID = 7L;

    private final IncidentWebhookConfig config = mock(IncidentWebhookConfig.class);
    private final IncidentWebhookSender sender = mock(IncidentWebhookSender.class);
    private final IncidentEpisodeRepository episodes = mock(IncidentEpisodeRepository.class);
    private final IncidentRepository incidents = mock(IncidentRepository.class);
    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);

    @BeforeEach
    void enabledHookAndAReceiverThatAnswers() {
        when(config.isEnabled()).thenReturn(true);
        when(config.linkBaseUrl()).thenReturn("https://inspector.example.com");
        when(sender.send(any())).thenReturn(Outcome.SENT);
        Incident incident = mock(Incident.class);
        when(incident.getId()).thenReturn(INCIDENT_ID);
        when(incident.getState()).thenReturn(IncidentState.OPEN);
        when(incident.getNormalizedMessage()).thenReturn("Order <N> failed");
        when(incident.getCountsByEngine()).thenReturn("{\"engine-a\":{\"order:v3\":4}}");
        when(incidents.findById(INCIDENT_ID)).thenReturn(Optional.of(incident));
    }

    private IncidentWebhookDispatcher dispatcher() {
        return new IncidentWebhookDispatcher(config, sender, episodes, incidents, clock);
    }

    private static IncidentEpisode episode(long id, IncidentState startState) {
        return episode(id, startState, INCIDENT_ID);
    }

    private static IncidentEpisode episode(long id, IncidentState startState, long incidentId) {
        IncidentEpisode episode = mock(IncidentEpisode.class);
        when(episode.getId()).thenReturn(id);
        when(episode.getIncidentId()).thenReturn(incidentId);
        when(episode.getStartState()).thenReturn(startState);
        when(episode.getStartedAt()).thenReturn(NOW.minusSeconds(600));
        when(episode.getEndedAt()).thenReturn(NOW.minusSeconds(60));
        return episode;
    }

    private static ArgumentMatcher<IncidentWebhookEvent> key(String dedupKey) {
        return event -> event != null && event.dedupKey().equals(dedupKey);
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

    /* ---------- start events ---------- */

    @Test
    void anUnsentStartIsSentOnceAndStampedOnlyAfterTheReceiverAnswered() {
        unsentStarts(episode(3, IncidentState.OPEN));

        dispatcher().dispatch();

        ArgumentCaptor<IncidentWebhookEvent> sent = ArgumentCaptor.forClass(IncidentWebhookEvent.class);
        InOrder order = inOrder(sender, episodes);
        order.verify(sender).send(sent.capture());
        order.verify(episodes).markWebhookStartSent(3L, NOW);
        assertThat(sent.getValue().dedupKey()).isEqualTo("7:3:OPEN");
        assertThat(sent.getValue().transition()).isEqualTo(Transition.OPEN);
        assertThat(sent.getValue().link()).isEqualTo("https://inspector.example.com/incidents/7");
        verify(sender, times(1)).send(any());
    }

    @Test
    void aRegressionEpisodeStartsWithARegressedEvent() {
        unsentStarts(episode(4, IncidentState.REGRESSED));

        dispatcher().dispatch();

        verify(sender).send(argThat(key("7:4:REGRESSED")));
    }

    @Test
    void onlyEpisodesOfTheLast24HoursAreAskedFor() {
        dispatcher().dispatch();

        verify(episodes).findWebhookStartUnsent(CUTOFF, IncidentWebhookDispatcher.BATCH_CAP);
        verify(episodes).findWebhookEndUnsent(CUTOFF, IncidentWebhookDispatcher.BATCH_CAP);
    }

    @Test
    void aFailedSendLeavesTheMarkerUnsetAndEndsTheRun() {
        unsentStarts(episode(3, IncidentState.OPEN), episode(4, IncidentState.REGRESSED));
        unsentEnds(episode(3, IncidentState.OPEN));
        when(sender.send(any())).thenReturn(Outcome.FAILED);

        dispatcher().dispatch();

        verify(sender, times(1)).send(any());
        verify(sender).send(argThat(key("7:3:OPEN")));
        verify(episodes, never()).markWebhookStartSent(anyLong(), any());
        verify(episodes, never()).markWebhookEndSent(anyLong(), any());
    }

    @Test
    void aFreshDispatcherAfterARestartSendsNothingForStampedEpisodes() {
        IncidentEpisode unsent = episode(3, IncidentState.OPEN);
        when(episodes.findWebhookStartUnsent(any(), anyInt()))
                .thenReturn(List.of(unsent))
                .thenReturn(List.of());
        dispatcher().dispatch();
        verify(episodes).markWebhookStartSent(3L, NOW);

        dispatcher().dispatch(); // a new instance: the only memory is the marker column

        verify(sender, times(1)).send(any());
        verify(episodes, times(1)).markWebhookStartSent(anyLong(), any());
    }

    /* ---------- resolved ---------- */

    @Test
    void anEndedEpisodeYieldsResolvedOnceWithItsStartEventFirstWhenStillUnsent() {
        IncidentEpisode ended = episode(3, IncidentState.OPEN);
        unsentStarts(ended);
        unsentEnds(ended);

        dispatcher().dispatch();

        InOrder order = inOrder(sender, episodes);
        order.verify(sender).send(argThat(key("7:3:OPEN")));
        order.verify(episodes).markWebhookStartSent(3L, NOW);
        order.verify(sender).send(argThat(key("7:3:RESOLVED")));
        order.verify(episodes).markWebhookEndSent(3L, NOW);
        verify(sender, times(2)).send(any());
    }

    @Test
    void aFailedResolvedSendLeavesTheEndMarkerUnset() {
        unsentEnds(episode(3, IncidentState.OPEN));
        when(sender.send(any())).thenReturn(Outcome.FAILED);

        dispatcher().dispatch();

        verify(sender).send(argThat(key("7:3:RESOLVED")));
        verify(episodes, never()).markWebhookEndSent(anyLong(), any());
    }

    /* ---------- reopened ---------- */

    @Test
    void aReopenedEpisodeIsAnnouncedAndItsEndMarkerClearedSoTheNextResolveIsSentAgain() {
        reopened(episode(3, IncidentState.OPEN));

        dispatcher().dispatch();

        InOrder order = inOrder(sender, episodes);
        order.verify(sender).send(argThat(key("7:3:REOPENED")));
        order.verify(episodes).clearWebhookEndSent(3L);
    }

    @Test
    void aFailedReopenedSendKeepsTheEndMarker() {
        reopened(episode(3, IncidentState.OPEN));
        when(sender.send(any())).thenReturn(Outcome.FAILED);

        dispatcher().dispatch();

        verify(sender).send(argThat(key("7:3:REOPENED")));
        verify(episodes, never()).clearWebhookEndSent(anyLong());
    }

    /* ---------- bounds ---------- */

    @Test
    void aDisabledHookReadsNothing() {
        when(config.isEnabled()).thenReturn(false);

        dispatcher().dispatch();
        dispatcher().onAggregationSampled(new AggregationSampledEvent(null, NOW));

        verify(config, times(2)).isEnabled();
        verifyNoInteractions(episodes, incidents, sender);
    }

    @Test
    void aFullBatchOfStartsLeavesNoBudgetForTheOtherFinders() {
        unsentStarts(LongStream.rangeClosed(1, IncidentWebhookDispatcher.BATCH_CAP)
                .mapToObj(id -> episode(id, IncidentState.OPEN))
                .toArray(IncidentEpisode[]::new));

        dispatcher().dispatch();

        verify(sender, times(IncidentWebhookDispatcher.BATCH_CAP)).send(any());
        verify(episodes, never()).findWebhookReopened(anyInt());
        verify(episodes, never()).findWebhookEndUnsent(any(), anyInt());
    }

    @Test
    void theRemainingBudgetIsPassedOn() {
        unsentStarts(episode(1, IncidentState.OPEN), episode(2, IncidentState.OPEN));
        reopened(episode(5, IncidentState.OPEN));

        dispatcher().dispatch();

        verify(episodes).findWebhookStartUnsent(CUTOFF, IncidentWebhookDispatcher.BATCH_CAP);
        verify(episodes).findWebhookReopened(IncidentWebhookDispatcher.BATCH_CAP - 2);
        verify(episodes).findWebhookEndUnsent(CUTOFF, IncidentWebhookDispatcher.BATCH_CAP - 3);
    }

    @Test
    void anEpisodeWhoseIncidentCannotBeReadIsSkippedAndTheRunGoesOn() {
        when(incidents.findById(99L)).thenReturn(Optional.empty());
        unsentStarts(episode(8, IncidentState.OPEN, 99L), episode(3, IncidentState.OPEN));

        dispatcher().dispatch();

        verify(sender, times(1)).send(any());
        verify(sender).send(argThat(key("7:3:OPEN")));
        verify(episodes, never()).markWebhookStartSent(eq(8L), any());
        verify(episodes).markWebhookStartSent(3L, NOW);
    }

    /* ---------- never blocks the sampler ---------- */

    @Test
    void theListenerReturnsWhileTheReceiverHangsAndASecondCycleDoesNotStartASecondScan() {
        CountDownLatch receiverAnswers = new CountDownLatch(1);
        when(sender.send(any())).thenAnswer(call -> {
            receiverAnswers.await();
            return Outcome.SENT;
        });
        unsentStarts(episode(3, IncidentState.OPEN));
        IncidentWebhookDispatcher dispatcher = dispatcher();
        AggregationSampledEvent cycle = new AggregationSampledEvent(null, NOW);

        assertTimeoutPreemptively(Duration.ofSeconds(2), () -> dispatcher.onAggregationSampled(cycle));
        verify(sender, timeout(5000)).send(any()); // the scan runs on its own thread and now hangs
        assertTimeoutPreemptively(Duration.ofSeconds(2), () -> dispatcher.onAggregationSampled(cycle));
        receiverAnswers.countDown();

        verify(episodes, timeout(5000)).markWebhookStartSent(3L, NOW);
        verify(episodes, timeout(5000)).findWebhookEndUnsent(any(), anyInt());
        verify(episodes, times(1)).findWebhookStartUnsent(any(), anyInt());
    }
}
