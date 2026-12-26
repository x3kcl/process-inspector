package io.inspector.incident.webhook;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.inspector.incident.Incident;
import io.inspector.incident.IncidentEpisode;
import io.inspector.incident.IncidentState;
import io.inspector.incident.webhook.IncidentWebhookEvent.Transition;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

/**
 * Rung 1 (unit-test-patterns): the incident webhook payload and its signature, no Spring and no
 * I/O. The payload is a whitelist: the raw sample message, the resolve reason, the resolver and the
 * ticket id never leave. The vector test is the signing scheme a receiver implements.
 */
class IncidentWebhookEventTest {

    private static final String RAW_SAMPLE = "Order 4711 for jane.doe@example.com failed";
    private static final String RESOLVE_REASON = "fixed by redeploying the mapper";
    private static final String RESOLVED_BY = "alice.operator";
    private static final String TICKET = "OPS-9913";
    private static final Instant STARTED = Instant.parse("2026-12-01T10:00:00Z");
    private static final Instant ENDED = Instant.parse("2026-12-01T11:30:00Z");
    private static final Instant NOW = Instant.parse("2026-12-01T12:00:00Z");

    private static final String SECRET = "test-secret-do-not-use";
    private static final byte[] BODY = "{\"dedupKey\":\"7:3:OPEN\"}".getBytes(StandardCharsets.UTF_8);
    private static final long SIGNED_AT = 1767225600L; // 2026-01-01T00:00:00Z
    // printf '%s' '1767225600.{"dedupKey":"7:3:OPEN"}' | openssl dgst -sha256 -hmac 'test-secret-do-not-use'
    private static final String VECTOR = "v1=c73f7efb0b3b7a4ce6e2f6214381633ec876df3ac3b257f23fca0d801d8718e6";

    private static Incident incident() {
        Incident incident = mock(Incident.class);
        when(incident.getId()).thenReturn(7L);
        when(incident.getState()).thenReturn(IncidentState.OPEN);
        when(incident.getSignatureHash()).thenReturn("abc123");
        when(incident.getExceptionClass()).thenReturn("java.lang.IllegalStateException");
        when(incident.getNormalizedMessage()).thenReturn("Order <N> for <EMAIL> failed");
        when(incident.getSampleRawMessage()).thenReturn(RAW_SAMPLE);
        when(incident.getLastTotal()).thenReturn(12L);
        when(incident.getCountsByEngine())
                .thenReturn("{\"engine-b\":{\"order:v3\":2},\"engine-a\":{\"order:v3\":7,\"invoice:v1\":3}}");
        return incident;
    }

    private static IncidentEpisode episode() {
        IncidentEpisode episode = mock(IncidentEpisode.class);
        when(episode.getId()).thenReturn(3L);
        when(episode.getStartedAt()).thenReturn(STARTED);
        when(episode.getEndedAt()).thenReturn(ENDED);
        when(episode.getResolveReason()).thenReturn(RESOLVE_REASON);
        when(episode.getResolvedBy()).thenReturn(RESOLVED_BY);
        when(episode.getTicketId()).thenReturn(TICKET);
        return episode;
    }

    private static IncidentWebhookEvent event(Transition transition) {
        return IncidentWebhookEvent.of(incident(), episode(), transition, "https://inspector.example.com", NOW);
    }

    @ParameterizedTest
    @EnumSource(value = Transition.class, mode = EnumSource.Mode.EXCLUDE, names = "GREW") // keyed by the ack
    void dedupKeyIsIncidentEpisodeAndTransition(Transition transition) {
        assertThat(event(transition).dedupKey()).isEqualTo("7:3:" + transition.name());
    }

    @Test
    void serializedJsonHasExactlyTheWhitelistedKeys() throws Exception {
        JsonNode json = new ObjectMapper().readTree(event(Transition.RESOLVED).toJson());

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
        assertThat(json.get("transition").asText()).isEqualTo("RESOLVED");
        assertThat(json.get("state").asText()).isEqualTo("OPEN");
        assertThat(json.get("signatureHash").asText()).isEqualTo("abc123");
        assertThat(json.get("exceptionClass").asText()).isEqualTo("java.lang.IllegalStateException");
        assertThat(json.get("total").asLong()).isEqualTo(12L);
        assertThat(json.get("link").asText()).isEqualTo("https://inspector.example.com/incidents/7");
    }

    @Test
    void messageIsTheNormalizedOneAndFreeTextNeverLeaves() {
        IncidentWebhookEvent event = event(Transition.RESOLVED);

        assertThat(event.message()).isEqualTo("Order <N> for <EMAIL> failed");
        String bytes = new String(event.toJson(), StandardCharsets.UTF_8);
        assertThat(bytes)
                .doesNotContain(RAW_SAMPLE)
                .doesNotContain("jane.doe")
                .doesNotContain(RESOLVE_REASON)
                .doesNotContain(RESOLVED_BY)
                .doesNotContain(TICKET);
    }

    @Test
    void countsAreSummedPerEngineAndDefinitionKeysStayHome() {
        IncidentWebhookEvent event = event(Transition.OPEN);

        assertThat(event.countsByEngine()).containsOnly(entry("engine-a", 10L), entry("engine-b", 2L));
        assertThat(event.engineIds()).containsExactly("engine-a", "engine-b");
        assertThat(new String(event.toJson(), StandardCharsets.UTF_8)).doesNotContain("order:v3");
    }

    @Test
    void occurredAtIsTheEpisodeStartTheEpisodeEndOrNow() {
        assertThat(event(Transition.OPEN).occurredAt()).isEqualTo("2026-12-01T10:00:00Z");
        assertThat(event(Transition.REGRESSED).occurredAt()).isEqualTo("2026-12-01T10:00:00Z");
        assertThat(event(Transition.RESOLVED).occurredAt()).isEqualTo("2026-12-01T11:30:00Z");
        assertThat(event(Transition.REOPENED).occurredAt()).isEqualTo("2026-12-01T12:00:00Z");
    }

    @Test
    void noLinkWithoutABaseUrl() {
        assertThat(IncidentWebhookEvent.of(incident(), episode(), Transition.OPEN, null, NOW)
                        .link())
                .isNull();
        assertThat(IncidentWebhookEvent.of(incident(), episode(), Transition.OPEN, " ", NOW)
                        .link())
                .isNull();
        assertThat(IncidentWebhookEvent.of(incident(), episode(), Transition.OPEN, "https://pi.example.com/", NOW)
                        .link())
                .isEqualTo("https://pi.example.com/incidents/7");
    }

    @Test
    void signatureIsHexHmacSha256OfTimestampDotBody() {
        IncidentWebhookSigner signer = new IncidentWebhookSigner(SECRET.getBytes(StandardCharsets.UTF_8));

        assertThat(signer.signature(Long.toString(SIGNED_AT), BODY)).isEqualTo(VECTOR);
    }

    @Test
    void verifyAcceptsExactly300SecondsOfSkewEitherWay() {
        IncidentWebhookSigner signer = new IncidentWebhookSigner(SECRET.getBytes(StandardCharsets.UTF_8));
        String timestamp = Long.toString(SIGNED_AT);

        assertThat(signer.verify(timestamp, VECTOR, BODY, Instant.ofEpochSecond(SIGNED_AT)))
                .isTrue();
        assertThat(signer.verify(timestamp, VECTOR, BODY, Instant.ofEpochSecond(SIGNED_AT + 300)))
                .isTrue();
        assertThat(signer.verify(timestamp, VECTOR, BODY, Instant.ofEpochSecond(SIGNED_AT - 300)))
                .isTrue();
        assertThat(signer.verify(timestamp, VECTOR, BODY, Instant.ofEpochSecond(SIGNED_AT + 301)))
                .isFalse();
        assertThat(signer.verify(timestamp, VECTOR, BODY, Instant.ofEpochSecond(SIGNED_AT - 301)))
                .isFalse();
    }

    @Test
    void verifyRejectsATamperedBodyAWrongSecretAndMalformedHeaders() {
        IncidentWebhookSigner signer = new IncidentWebhookSigner(SECRET.getBytes(StandardCharsets.UTF_8));
        Instant now = Instant.ofEpochSecond(SIGNED_AT);
        String timestamp = Long.toString(SIGNED_AT);
        byte[] tampered = BODY.clone();
        tampered[tampered.length - 2] ^= 1;

        assertThat(signer.verify(timestamp, VECTOR, tampered, now)).isFalse();
        assertThat(new IncidentWebhookSigner("other".getBytes(StandardCharsets.UTF_8))
                        .verify(timestamp, VECTOR, BODY, now))
                .isFalse();
        assertThat(signer.verify(Long.toString(SIGNED_AT + 1), VECTOR, BODY, now))
                .isFalse();
        assertThat(signer.verify("not-a-number", VECTOR, BODY, now)).isFalse();
        assertThat(signer.verify(timestamp, VECTOR.substring(3), BODY, now)).isFalse();
        assertThat(signer.verify(null, VECTOR, BODY, now)).isFalse();
        assertThat(signer.verify(timestamp, null, BODY, now)).isFalse();
    }

    @Test
    void theSecretNeverShowsInToString() {
        IncidentWebhookSigner signer = new IncidentWebhookSigner(SECRET.getBytes(StandardCharsets.UTF_8));

        assertThat(signer.toString()).doesNotContain(SECRET);
    }

    private static java.util.Map.Entry<String, Long> entry(String key, long value) {
        return java.util.Map.entry(key, value);
    }
}
