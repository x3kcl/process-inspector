package io.inspector.incident.webhook;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Clock;
import java.time.Duration;
import java.util.Optional;
import java.util.function.Supplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/**
 * Sends one signed incident event (P-71a) or storm digest (P-71b). Synchronous and bounded: at most {@value #ATTEMPTS}
 * tries, each with a 2 s connect and a 3 s response timeout, no redirects. A 5xx answer or an I/O
 * error is tried again at once; any other non-2xx answer (a redirect included) fails without
 * another try. The caller must be on a virtual thread, never in a request or the ledger
 * transaction.
 *
 * <p>The target is fetched (and so re-validated and re-pinned, see
 * {@link IncidentWebhookConfig#target()}) before every try. Logs carry the dedup key, the try and
 * the status or exception class only: never the URL, the secret or the body.
 */
@Component
public class IncidentWebhookSender {

    private static final Logger log = LoggerFactory.getLogger(IncidentWebhookSender.class);

    static final int ATTEMPTS = 3;

    /** What became of one event. */
    public enum Outcome {
        SENT,
        FAILED
    }

    private final Supplier<Optional<URI>> target;
    private final IncidentWebhookSigner signer;
    private final Clock clock;
    private final Duration readTimeout;
    private final HttpClient http = HttpClient.newBuilder()
            .version(HttpClient.Version.HTTP_1_1)
            .connectTimeout(Duration.ofSeconds(2))
            .followRedirects(HttpClient.Redirect.NEVER)
            .build();

    @Autowired
    public IncidentWebhookSender(IncidentWebhookConfig config, Clock clock) {
        this(config::target, config.signer(), clock, Duration.ofSeconds(3));
    }

    IncidentWebhookSender(
            Supplier<Optional<URI>> target, IncidentWebhookSigner signer, Clock clock, Duration readTimeout) {
        this.target = target;
        this.signer = signer;
        this.clock = clock;
        this.readTimeout = readTimeout;
    }

    /** Sends one storm digest (P-71b), with the bounds of {@link #send}. */
    public Outcome sendDigest(IncidentWebhookDigest digest) {
        return post(digest.toJson(), digest.dedupKey());
    }

    public Outcome send(IncidentWebhookEvent event) {
        return post(event.toJson(), event.dedupKey());
    }

    private Outcome post(byte[] body, String dedupKey) {
        for (int attempt = 1; attempt <= ATTEMPTS; attempt++) {
            Optional<URI> uri = target.get();
            if (uri.isEmpty()) {
                return Outcome.FAILED;
            }
            String timestamp = Long.toString(clock.instant().getEpochSecond());
            HttpRequest request = HttpRequest.newBuilder(uri.get())
                    .timeout(readTimeout)
                    .header("Content-Type", "application/json")
                    .header(IncidentWebhookSigner.TIMESTAMP_HEADER, timestamp)
                    .header(IncidentWebhookSigner.SIGNATURE_HEADER, signer.signature(timestamp, body))
                    .POST(HttpRequest.BodyPublishers.ofByteArray(body))
                    .build();
            try {
                int status = http.send(request, HttpResponse.BodyHandlers.discarding())
                        .statusCode();
                if (status >= 200 && status < 300) {
                    return Outcome.SENT;
                }
                log.warn("INCIDENT_WEBHOOK_FAILED event={} try={} status={}", dedupKey, attempt, status);
                if (status < 500) {
                    return Outcome.FAILED;
                }
            } catch (IOException e) {
                log.warn(
                        "INCIDENT_WEBHOOK_FAILED event={} try={} error={}",
                        dedupKey,
                        attempt,
                        e.getClass().getSimpleName());
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return Outcome.FAILED;
            }
        }
        return Outcome.FAILED;
    }
}
