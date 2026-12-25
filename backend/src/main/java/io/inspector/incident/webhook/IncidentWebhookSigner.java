package io.inspector.incident.webhook;

import java.time.Instant;

/** Signs and verifies incident webhook requests (P-71a). */
public final class IncidentWebhookSigner {

    public static final String TIMESTAMP_HEADER = "X-Inspector-Timestamp";
    public static final String SIGNATURE_HEADER = "X-Inspector-Signature";

    public IncidentWebhookSigner(byte[] secret) {}

    public String signature(String timestamp, byte[] body) {
        return "";
    }

    public boolean verify(String timestamp, String signature, byte[] body, Instant now) {
        return false;
    }
}
