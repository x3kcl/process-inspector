package io.inspector.incident.webhook;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.atLeast;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.inspector.incident.Incident;
import io.inspector.incident.IncidentEpisode;
import io.inspector.incident.IncidentEpisodeRepository;
import io.inspector.incident.IncidentRepository;
import io.inspector.incident.IncidentState;
import io.inspector.incident.webhook.IncidentWebhookEvent.Transition;
import io.inspector.incident.webhook.IncidentWebhookSender.Outcome;
import io.inspector.triage.ErrorGroupGrowth;
import io.inspector.triage.ErrorGroupGrowth.Grown;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.stream.LongStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;

/**
 * Rung 1 (unit-test-patterns), P-71c: the GREW event of an acknowledged error group, its place
 * between the ledger transitions, and the storm cap. Which groups grew is
 * {@code ErrorGroupGrowthTest}.
 */
class IncidentWebhookGrowthTest {

    private static final Instant NOW = Instant.parse("2026-12-01T12:00:00Z");
    private static final Instant SEEN = NOW.minusSeconds(5);

    private final IncidentWebhookConfig config = mock(IncidentWebhookConfig.class);
    private final IncidentWebhookSender sender = mock(IncidentWebhookSender.class);
    private final IncidentEpisodeRepository episodes = mock(IncidentEpisodeRepository.class);
    private final IncidentRepository incidents = mock(IncidentRepository.class);
    private final ErrorGroupGrowth growth = mock(ErrorGroupGrowth.class);

    @BeforeEach
    void enabledHookAndAReceiverThatAnswers() {
        when(config.isEnabled()).thenReturn(true);
        when(config.linkBaseUrl()).thenReturn("https://inspector.example.com");
        when(sender.send(any())).thenReturn(Outcome.SENT);
        when(sender.sendDigest(any())).thenReturn(Outcome.SENT);
        Incident known = incident(7);
        when(incidents.findById(7L)).thenReturn(Optional.of(known));
    }

    private void dispatch(int stormCapPerMinute) {
        new IncidentWebhookDispatcher(
                        config,
                        sender,
                        episodes,
                        incidents,
                        Clock.fixed(NOW, ZoneOffset.UTC),
                        new SimpleMeterRegistry(),
                        new IncidentWebhookProperties(null, null, null, null, null, stormCapPerMinute),
                        growth)
                .dispatch();
    }

    private static Incident incident(long id) {
        Incident incident = mock(Incident.class);
        when(incident.getId()).thenReturn(id);
        when(incident.getState()).thenReturn(IncidentState.OPEN);
        when(incident.getNormalizedMessage()).thenReturn("Order <N> failed");
        when(incident.getLastTotal()).thenReturn(25L);
        when(incident.getLastSeen()).thenReturn(SEEN);
        when(incident.getCountsByEngine()).thenReturn("{\"engine-a\":{\"order:v3\":25}}");
        return incident;
    }

    private static Grown grown(long incidentId, long ackId) {
        return new Grown(incident(incidentId), ackId, List.of(ackId));
    }

    private void unannounced(Grown... rows) {
        when(growth.unannounced(any())).thenReturn(List.of(rows));
    }

    private void unsentStart(IncidentEpisode episode) {
        when(episodes.findWebhookStartUnsent(any(), anyInt())).thenReturn(List.of(episode));
    }

    private void unsentEnd(IncidentEpisode episode) {
        when(episodes.findWebhookEndUnsent(any(), anyInt())).thenReturn(List.of(episode));
    }

    private static IncidentEpisode episode(long id) {
        IncidentEpisode episode = mock(IncidentEpisode.class);
        when(episode.getId()).thenReturn(id);
        when(episode.getIncidentId()).thenReturn(7L);
        when(episode.getStartState()).thenReturn(IncidentState.OPEN);
        when(episode.getStartedAt()).thenReturn(NOW.minusSeconds(600));
        when(episode.getEndedAt()).thenReturn(NOW.minusSeconds(60));
        return episode;
    }

    private List<String> sentKeys() {
        ArgumentCaptor<IncidentWebhookEvent> sent = ArgumentCaptor.forClass(IncidentWebhookEvent.class);
        verify(sender, atLeast(0)).send(sent.capture());
        return sent.getAllValues().stream().map(IncidentWebhookEvent::dedupKey).toList();
    }

    @Test
    void aGrownGroupIsSentUnderItsIncidentAndAcknowledgementAndStampedAfterTheReceiverAnswered() {
        Grown grown = grown(7, 42);
        unannounced(grown);

        dispatch(20);

        assertThat(sentKeys()).containsExactly("7:ack-42:GREW");
        InOrder order = inOrder(sender, growth);
        order.verify(sender).send(any());
        order.verify(growth).markAnnounced(grown, NOW);
        verify(growth).unannounced(NOW.minus(Duration.ofHours(24)));
    }

    @Test
    void thePayloadIsTheWhitelistOfEveryOtherEvent() throws Exception {
        unannounced(grown(7, 42));

        dispatch(20);

        assertThat(sentKeys()).hasSize(1);
        ArgumentCaptor<IncidentWebhookEvent> sent = ArgumentCaptor.forClass(IncidentWebhookEvent.class);
        verify(sender).send(sent.capture());
        JsonNode json = new ObjectMapper().readTree(sent.getValue().toJson());
        List<String> keys = new ArrayList<>();
        json.fieldNames().forEachRemaining(keys::add);
        assertThat(keys)
                .containsExactlyInAnyOrder(
                        "dedupKey",
                        "transition",
                        "state",
                        "signatureHash",
                        "exceptionClass",
                        "message",
                        "total",
                        "countsByEngine",
                        "engineIds",
                        "link",
                        "occurredAt");
        assertThat(json.get("transition").asText()).isEqualTo("GREW");
        assertThat(json.get("total").asLong()).isEqualTo(25);
        assertThat(json.get("link").asText()).isEqualTo("https://inspector.example.com/incidents/7");
        assertThat(json.get("occurredAt").asText()).isEqualTo("2026-12-01T11:59:55Z"); // the observation
    }

    @Test
    void aFailedSendLeavesTheStampUnsetAndEndsTheRun() {
        unannounced(grown(7, 42), grown(8, 43));
        unsentEnd(episode(3));
        when(sender.send(any())).thenReturn(Outcome.FAILED);

        dispatch(20);

        assertThat(sentKeys()).containsExactly("7:ack-42:GREW");
        verify(growth, never()).markAnnounced(any(), any());
        verify(episodes, never()).markWebhookEndSent(anyLong(), any());
    }

    @Test
    void openingsGoFirstThenGrowthThenResolves() {
        unsentStart(episode(3));
        unsentEnd(episode(2));
        unannounced(grown(7, 42));

        dispatch(20);

        assertThat(sentKeys()).containsExactly("7:3:OPEN", "7:ack-42:GREW", "7:2:RESOLVED");
    }

    @Test
    void growthCountsForTheStormCapAndIsCountedInTheDigestWithoutAnEpisodeKey() {
        Grown first = grown(8, 42);
        Grown second = grown(9, 43);
        unsentStart(episode(3));
        unannounced(first, second);

        dispatch(2); // one opening and two grown groups: one more than the cap

        assertThat(sentKeys()).isEmpty();
        ArgumentCaptor<IncidentWebhookDigest> digest = ArgumentCaptor.forClass(IncidentWebhookDigest.class);
        verify(sender, times(1)).sendDigest(digest.capture());
        assertThat(digest.getValue().total()).isEqualTo(3);
        assertThat(digest.getValue().counts().get(Transition.GREW)).isEqualTo(2L);
        assertThat(digest.getValue().counts().get(Transition.OPEN)).isEqualTo(1L);
        assertThat(digest.getValue().incidentIds()).containsExactly(7L, 8L, 9L);
        assertThat(digest.getValue().episodeKeys()).containsExactly("7:3"); // no resolve follows a growth
        verify(growth).markAnnounced(first, NOW);
        verify(growth).markAnnounced(second, NOW);
    }

    @Test
    void aFailedDigestLeavesTheStampsUnset() {
        unannounced(grown(7, 42), grown(8, 43));
        when(sender.sendDigest(any())).thenReturn(Outcome.FAILED);

        dispatch(1);

        verify(sender, times(1)).sendDigest(any());
        verify(growth, never()).markAnnounced(any(), any());
    }

    @Test
    void withoutAStormCapGrowthTakesWhatIsLeftOfTheBudgetOfTheScan() {
        unsentStart(episode(3));
        Grown[] rows = LongStream.rangeClosed(1, IncidentWebhookDispatcher.BATCH_CAP)
                .mapToObj(ackId -> grown(7, ackId))
                .toArray(Grown[]::new);
        unannounced(rows);

        dispatch(0);

        assertThat(sentKeys()).hasSize(IncidentWebhookDispatcher.BATCH_CAP).startsWith("7:3:OPEN", "7:ack-1:GREW");
        verify(growth, times(IncidentWebhookDispatcher.BATCH_CAP - 1)).markAnnounced(any(), any());
        verify(sender, never()).sendDigest(any());
    }

    @Test
    void aDisabledHookDoesNotAskForGrowth() {
        when(config.isEnabled()).thenReturn(false);

        dispatch(20);

        verifyNoInteractions(growth, sender);
    }
}
