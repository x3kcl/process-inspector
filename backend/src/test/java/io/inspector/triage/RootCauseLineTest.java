package io.inspector.triage;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/**
 * Rung 1 (unit-test-patterns): the deepest cause of an exception stacktrace, the line the
 * instance banner shows under the wrapper message (#960). Display only: it never feeds the
 * signature hash.
 */
class RootCauseLineTest {

    private static final String THREE_LEVELS = String.join(
            "\n",
            "org.flowable.common.engine.api.FlowableException: Error while evaluating expression: ${amount % divisor}",
            "\tat org.flowable.engine.impl.el.JuelExpression.getValue(JuelExpression.java:60)",
            "Caused by: org.flowable.common.engine.impl.javax.el.ELException: evaluation failed",
            "\tat org.flowable.common.engine.impl.de.odysseus.el.tree.impl.ast.AstBinary.eval(AstBinary.java:106)",
            "\t... 73 more",
            "Caused by: java.lang.ArithmeticException: / by zero",
            "\tat java.base/java.math.BigDecimal.remainder(BigDecimal.java:2001)",
            "\t... 81 more",
            "");

    @Test
    void aThreeLevelTraceReturnsTheLastCausedByLineWithoutThePrefix() {
        assertThat(ErrorSignatureNormalizer.deepestCause(THREE_LEVELS))
                .isEqualTo("java.lang.ArithmeticException: / by zero");
    }

    @Test
    void windowsLineEndingsLeaveNoCarriageReturnOnTheCause() {
        assertThat(ErrorSignatureNormalizer.deepestCause(THREE_LEVELS.replace("\n", "\r\n")))
                .isEqualTo("java.lang.ArithmeticException: / by zero");
    }

    @Test
    void aTraceWithoutCausedByReturnsItsHeadLine() {
        String trace =
                "java.net.UnknownHostException: billing.internal\n\tat java.base/java.net.InetAddress.x(I.java:1)\n";

        assertThat(ErrorSignatureNormalizer.deepestCause(trace))
                .isEqualTo("java.net.UnknownHostException: billing.internal");
    }

    @Test
    void nullAndBlankReturnNull() {
        assertThat(ErrorSignatureNormalizer.deepestCause(null)).isNull();
        assertThat(ErrorSignatureNormalizer.deepestCause("")).isNull();
        assertThat(ErrorSignatureNormalizer.deepestCause("  \n\t ")).isNull();
    }

    @Test
    void aCauseLineIsCutAtFiveHundredCharacters() {
        String prefix = "java.lang.IllegalStateException: ";
        String atCap = prefix + "x".repeat(500 - prefix.length());

        assertThat(ErrorSignatureNormalizer.deepestCause("a.B: wrapper\nCaused by: " + atCap + "\n"))
                .isEqualTo(atCap);
        assertThat(ErrorSignatureNormalizer.deepestCause("a.B: wrapper\nCaused by: " + atCap + "y\n"))
                .isEqualTo(atCap);
        assertThat(ErrorSignatureNormalizer.deepestCause("a.B: wrapper\nCaused by: " + prefix + "x".repeat(5000)))
                .hasSize(500)
                .startsWith(prefix);
    }
}
