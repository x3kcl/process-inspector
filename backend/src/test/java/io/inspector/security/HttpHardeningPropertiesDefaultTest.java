package io.inspector.security;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;

/**
 * Rung 1: the documented posture is "CSP enforces". A deployment that replaces application.yml and leaves
 * {@code inspector.security.http.csp-report-only} out must get the enforcing header, not report-only.
 */
class HttpHardeningPropertiesDefaultTest {

    private static HttpHardeningProperties withReportOnly(Boolean cspReportOnly) {
        return new HttpHardeningProperties(null, cspReportOnly, null, false, null, null);
    }

    @Test
    void anAbsentKeyEnforces() {
        assertThat(withReportOnly(null).cspReportOnlyOrDefault()).isFalse();
    }

    @Test
    void anExplicitTrueIsReportOnly() {
        assertThat(withReportOnly(Boolean.TRUE).cspReportOnlyOrDefault()).isTrue();
    }

    @Test
    void anExplicitFalseEnforces() {
        assertThat(withReportOnly(Boolean.FALSE).cspReportOnlyOrDefault()).isFalse();
    }

    /** P-93c (#974): one policy for the whole application, so neither half can drift from the other. */
    @Test
    void theDefaultPolicyIsTheOneNginxSends() throws IOException {
        String nginx = Files.readString(Path.of("..", "frontend", "nginx.conf"));
        List<String> policies = Pattern.compile("add_header Content-Security-Policy \"([^\"]+)\" always;")
                .matcher(nginx)
                .results()
                .map(match -> match.group(1))
                .distinct()
                .toList();
        assertThat(policies).hasSize(1);
        assertThat(withReportOnly(null).cspOrDefault())
                .contains("script-src 'self';")
                .isEqualTo(policies.getFirst());
    }
}
