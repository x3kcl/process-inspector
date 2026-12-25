package io.inspector.security;

import static org.assertj.core.api.Assertions.assertThat;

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
}
