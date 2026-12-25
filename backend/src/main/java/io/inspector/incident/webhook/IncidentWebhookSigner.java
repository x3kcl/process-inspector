package io.inspector.incident.webhook;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.HexFormat;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Signs incident webhook requests (P-71a) and is the reference a receiver verifies against.
 *
 * <p>Scheme {@code v1}: {@code X-Inspector-Timestamp} is the send time in epoch seconds;
 * {@code X-Inspector-Signature} is {@code v1=} plus the lowercase hex HMAC-SHA256, keyed with the
 * shared secret, of {@code <timestamp>.<raw request body>}. A receiver recomputes it over the raw
 * bytes, compares in constant time and rejects a timestamp more than 300 seconds from its clock
 * (replay window).
 */
public final class IncidentWebhookSigner {

    public static final String TIMESTAMP_HEADER = "X-Inspector-Timestamp";
    public static final String SIGNATURE_HEADER = "X-Inspector-Signature";
    static final long REPLAY_WINDOW_SECONDS = 300;

    private final byte[] secret;

    public IncidentWebhookSigner(byte[] secret) {
        this.secret = secret.clone();
    }

    /** The {@code X-Inspector-Signature} value for {@code timestamp} and {@code body}. */
    public String signature(String timestamp, byte[] body) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret, "HmacSHA256"));
            mac.update((timestamp + ".").getBytes(StandardCharsets.UTF_8));
            return "v1=" + HexFormat.of().formatHex(mac.doFinal(body));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HmacSHA256 is not available", e);
        }
    }

    /** True when the signature matches and the timestamp is within the replay window of {@code now}. */
    public boolean verify(String timestamp, String signature, byte[] body, Instant now) {
        if (timestamp == null || signature == null) {
            return false;
        }
        long sentAt;
        try {
            sentAt = Long.parseLong(timestamp);
        } catch (NumberFormatException e) {
            return false;
        }
        if (Math.abs(now.getEpochSecond() - sentAt) > REPLAY_WINDOW_SECONDS) {
            return false;
        }
        return MessageDigest.isEqual(
                signature(timestamp, body).getBytes(StandardCharsets.UTF_8),
                signature.getBytes(StandardCharsets.UTF_8));
    }
}
