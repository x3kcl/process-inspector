package io.inspector.incident.webhook;

import static com.github.tomakehurst.wiremock.client.WireMock.aResponse;
import static com.github.tomakehurst.wiremock.client.WireMock.anyRequestedFor;
import static com.github.tomakehurst.wiremock.client.WireMock.anyUrl;
import static com.github.tomakehurst.wiremock.client.WireMock.post;
import static com.github.tomakehurst.wiremock.client.WireMock.postRequestedFor;
import static com.github.tomakehurst.wiremock.client.WireMock.urlEqualTo;
import static com.github.tomakehurst.wiremock.core.WireMockConfiguration.options;
import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;

import com.github.tomakehurst.wiremock.WireMockServer;
import com.github.tomakehurst.wiremock.stubbing.Scenario;
import com.github.tomakehurst.wiremock.verification.LoggedRequest;
import io.inspector.incident.webhook.IncidentWebhookEvent.Transition;
import io.inspector.incident.webhook.IncidentWebhookSender.Outcome;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Rung 2 (unit-test-patterns): the signed sender against a stubbed receiver. The sender is built
 * from an already-validated URI; the guard itself is {@link IncidentWebhookConfigTest}.
 */
class IncidentWebhookSenderTest {

    private static final Instant NOW = Instant.parse("2026-12-01T12:00:00Z");
    private static final IncidentWebhookSigner SIGNER =
            new IncidentWebhookSigner("test-secret-do-not-use".getBytes(StandardCharsets.UTF_8));
    private static final IncidentWebhookEvent EVENT = new IncidentWebhookEvent(
            "7:3:OPEN",
            Transition.OPEN,
            "OPEN",
            "abc123",
            "java.lang.IllegalStateException",
            "Order <N> failed",
            12,
            Map.of("engine-a", 12L),
            List.of("engine-a"),
            "https://inspector.example.com/incidents/7",
            "2026-12-01T10:00:00Z");

    private WireMockServer receiver;
    private final AtomicInteger targetChecks = new AtomicInteger();

    @BeforeEach
    void setUp() {
        receiver = new WireMockServer(options().dynamicPort());
        receiver.start();
    }

    @AfterEach
    void tearDown() {
        receiver.stop();
    }

    private IncidentWebhookSender sender(Duration readTimeout) {
        URI target = URI.create("http://localhost:" + receiver.port() + "/hook?auth=tk");
        return new IncidentWebhookSender(
                () -> {
                    targetChecks.incrementAndGet();
                    return Optional.of(target);
                },
                SIGNER,
                Clock.fixed(NOW, ZoneOffset.UTC),
                readTimeout);
    }

    private IncidentWebhookSender sender() {
        return sender(Duration.ofSeconds(3));
    }

    /** One stub per attempt: the n-th request gets the n-th status. */
    private void respondInOrder(int... statuses) {
        for (int i = 0; i < statuses.length; i++) {
            receiver.stubFor(post(anyUrl())
                    .inScenario("attempts")
                    .whenScenarioStateIs(i == 0 ? Scenario.STARTED : "attempt-" + i)
                    .willSetStateTo("attempt-" + (i + 1))
                    .willReturn(aResponse().withStatus(statuses[i])));
        }
    }

    @Test
    void postsTheExactJsonWithATimestampAndASignatureThatVerify() {
        respondInOrder(200);

        Outcome outcome = sender().send(EVENT);

        assertThat(outcome).isEqualTo(Outcome.SENT);
        List<LoggedRequest> requests = receiver.findAll(postRequestedFor(urlEqualTo("/hook?auth=tk")));
        assertThat(requests).hasSize(1);
        LoggedRequest request = requests.get(0);
        assertThat(request.getBody()).isEqualTo(EVENT.toJson());
        assertThat(request.getHeader("Content-Type")).isEqualTo("application/json");
        String timestamp = request.getHeader(IncidentWebhookSigner.TIMESTAMP_HEADER);
        assertThat(timestamp).isEqualTo(Long.toString(NOW.getEpochSecond()));
        assertThat(SIGNER.verify(
                        timestamp, request.getHeader(IncidentWebhookSigner.SIGNATURE_HEADER), request.getBody(), NOW))
                .isTrue();
    }

    @Test
    void twoServerErrorsThenSuccessIsSentAfterThreeRequests() {
        respondInOrder(500, 500, 200);

        assertThat(sender().send(EVENT)).isEqualTo(Outcome.SENT);
        receiver.verify(3, anyRequestedFor(anyUrl()));
    }

    @Test
    void threeServerErrorsFailAfterExactlyThreeRequests() {
        respondInOrder(500, 503, 500, 200);

        assertThat(sender().send(EVENT)).isEqualTo(Outcome.FAILED);
        receiver.verify(3, anyRequestedFor(anyUrl()));
    }

    @Test
    void aRedirectIsNotFollowedAndNotRetried() {
        receiver.stubFor(post(urlEqualTo("/hook?auth=tk"))
                .willReturn(aResponse().withStatus(302).withHeader("Location", "/elsewhere")));
        receiver.stubFor(post(urlEqualTo("/elsewhere")).willReturn(aResponse().withStatus(200)));

        assertThat(sender().send(EVENT)).isEqualTo(Outcome.FAILED);
        receiver.verify(1, anyRequestedFor(anyUrl()));
        receiver.verify(0, anyRequestedFor(urlEqualTo("/elsewhere")));
    }

    @Test
    void aClientErrorIsNotRetried() {
        respondInOrder(404, 200);

        assertThat(sender().send(EVENT)).isEqualTo(Outcome.FAILED);
        receiver.verify(1, anyRequestedFor(anyUrl()));
    }

    @Test
    void aSlowReceiverIsCutAtTheReadTimeoutOnEachOfThreeTries() {
        receiver.stubFor(post(anyUrl()).willReturn(aResponse().withStatus(200).withFixedDelay(20_000)));
        IncidentWebhookSender sender = sender(Duration.ofMillis(300));

        CompletableFuture<Outcome> outcome = CompletableFuture.supplyAsync(() -> sender.send(EVENT));

        await().atMost(Duration.ofSeconds(10)).until(outcome::isDone);
        assertThat(outcome.join()).isEqualTo(Outcome.FAILED);
        receiver.verify(3, anyRequestedFor(anyUrl()));
    }

    @Test
    void theTargetIsCheckedBeforeEveryAttempt() {
        respondInOrder(500, 500, 200);

        sender().send(EVENT);

        assertThat(targetChecks).hasValue(3);
    }

    @Test
    void aRejectedTargetFailsWithoutAnyRequest() {
        IncidentWebhookSender sender = new IncidentWebhookSender(
                Optional::empty, SIGNER, Clock.fixed(NOW, ZoneOffset.UTC), Duration.ofSeconds(3));
        respondInOrder(200);

        assertThat(sender.send(EVENT)).isEqualTo(Outcome.FAILED);
        receiver.verify(0, anyRequestedFor(anyUrl()));
    }
}
