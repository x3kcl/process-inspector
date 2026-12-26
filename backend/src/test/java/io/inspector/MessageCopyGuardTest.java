package io.inspector;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;

/**
 * P-45d (#975): no internal id in a backend message. The UI shows refusals, item notes and audit
 * reasons as they are, and the audit log stores them, so an operator must not read "is protected
 * (R-SAFE-05)". The backend twin of {@code frontend/src/uiCopyGuard.test.ts}: a source scan of the
 * string literals and text blocks under {@code src/main/java}. Comments never count, and neither do
 * the arguments of a {@code log.…(} call, which reach a maintainer only.
 */
class MessageCopyGuardTest {

    private static final Path MAIN_SOURCE_ROOT = Path.of("src", "main", "java", "io", "inspector");

    /** A requirement id (R-SAFE-05), an issue reference ('issue #102', '(#102') or a design-doc section. */
    private static final Pattern INTERNAL_ID =
            Pattern.compile("\\bR-[A-Z]{2,5}-\\d+\\b|\\bissue #\\d+|\\(#\\d+\\b|\\b(?:ARCH|SPEC) §");

    /** One comment, text block, string or char literal; literals are the named groups. */
    private static final Pattern TOKEN = Pattern.compile("//[^\\n]*|/\\*(?s:.*?)\\*/"
            + "|\"\"\"(?<block>(?s:.*?))\"\"\"|\"(?<text>(?:\\\\.|[^\"\\\\\\n])*+)\"|'(?:\\\\.|[^'\\\\\\n])+'");

    private static final Pattern STATEMENT_END = Pattern.compile("(?s).*[;{}]");
    private static final Pattern LOG_CALL = Pattern.compile("\\blog\\.(?:trace|debug|info|warn|error)\\(");

    /** 'file:line text' for every message literal of one source file that carries an internal id. */
    private static List<String> internalIds(String file, String source) {
        List<String> found = new ArrayList<>();
        StringBuilder statement = new StringBuilder(); // the code of the current statement, literals left out
        Matcher token = TOKEN.matcher(source);
        int end = 0;
        while (token.find()) {
            String code = source.substring(end, token.start());
            Matcher boundary = STATEMENT_END.matcher(code);
            if (boundary.lookingAt()) {
                statement.setLength(0);
                code = code.substring(boundary.end());
            }
            statement.append(code);
            end = token.end();
            String literal = token.group("block") != null ? token.group("block") : token.group("text");
            if (literal != null
                    && INTERNAL_ID.matcher(literal).find()
                    && !LOG_CALL.matcher(statement).find()) {
                long line = source.substring(0, token.start()).lines().count();
                found.add(file + ":" + line + " " + literal.strip());
            }
        }
        return found;
    }

    @Test
    void catchesAnIdInAMessageAndIgnoresCommentsAndLogCalls() {
        String source = String.join(
                "\n",
                "/* R-SAFE-05 in a comment */ class Planted { // R-SAFE-05",
                "  String a = \"is protected (R-SAFE-05): \\\"\";",
                "  String b = \"x; y\" + \" (ADMIN on prod engines, ARCH §5).\";",
                "  char q = '\"'; String c = \"\"\"see issue #102\"\"\";",
                "  void m() { log.warn(\"a; b\" + \" dropped (#372)\", id); }",
                "  String d = \"Fixed (#12)\"; // http://example",
                "  String e = \"flowable-engine #4360, ISO-8601, R-rated 5\";",
                "}");
        assertThat(internalIds("Planted.java", source))
                .containsExactly(
                        "Planted.java:2 is protected (R-SAFE-05): \\\"",
                        "Planted.java:3 (ADMIN on prod engines, ARCH §5).",
                        "Planted.java:4 see issue #102",
                        "Planted.java:6 Fixed (#12)");
    }

    @Test
    void noBackendMessageCarriesAnInternalId() throws IOException {
        List<Path> sources;
        try (Stream<Path> files = Files.walk(MAIN_SOURCE_ROOT)) {
            sources = files.filter(p -> p.toString().endsWith(".java")).sorted().toList();
        }
        assertThat(sources).as("run from the backend/ module directory").hasSizeGreaterThan(100);

        List<String> offenders = new ArrayList<>();
        for (Path path : sources) {
            offenders.addAll(internalIds(MAIN_SOURCE_ROOT.relativize(path).toString(), Files.readString(path)));
        }
        assertThat(offenders)
                .as("say it in words: the reader does not know the requirement register")
                .isEmpty();
    }
}
