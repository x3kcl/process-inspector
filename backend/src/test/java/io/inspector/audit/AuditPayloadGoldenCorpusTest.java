package io.inspector.audit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.inspector.audit.AuditChainVerifier.AuditIntegrityReport;
import io.inspector.audit.AuditChainVerifier.AuditIntegrityReport.FindingType;
import java.io.IOException;
import java.io.InputStream;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.Pageable;

/**
 * Issue #881 (Jackson 3 preparation): a frozen corpus of audit payloads. The audit chain is
 * verified by parsing the stored jsonb text and writing it again with the live {@link
 * ObjectMapper}; the bytes that come out are hashed. A changed serializer default would
 * therefore make every old row fail verification. This test pins the exact bytes and the exact
 * 64-hex chain hash per case, so such a change fails here first.
 *
 * <p>{@code audit-golden/corpus.json} was generated once from the code as of #881 and is now
 * hand-frozen: never regenerate it to make this test pass. A red case means stored chains in the
 * field no longer verify. The jsonb text in the corpus is what a real Postgres 16 returned;
 * {@link AuditGoldenCorpusJsonbIT} proves that against a database.
 *
 * <p>Cases with a {@code knownDivergent} reason do not survive the jsonb round trip today. They
 * pin the current (wrong) behaviour: the verifier reports a hash mismatch for them.
 */
class AuditPayloadGoldenCorpusTest {

    private final ObjectMapper mapper = new ObjectMapper();
    private final List<GoldenCase> corpus = loadCorpus(mapper);

    @Test
    void theCorpusCoversBothRoundTrippingAndKnownDivergentCases() {
        assertThat(corpus).extracting(GoldenCase::name).doesNotHaveDuplicates().hasSize(20);
        assertThat(corpus).filteredOn(GoldenCase::divergent).hasSize(4);
    }

    @Test
    void theCanonicalPayloadSerialisesToTheFrozenCompactBytes() throws Exception {
        for (GoldenCase c : corpus) {
            String actual = c.input() == null ? null : mapper.writeValueAsString(c.canonicalInput());

            assertThat(actual).as("compact text of %s", c.name()).isEqualTo(c.compact());
        }
    }

    @Test
    void theChainHashOfEachEntryIsTheFrozenHash() {
        for (GoldenCase c : corpus) {
            assertThat(c.chainHash()).as("frozen hash of %s", c.name()).matches("[0-9a-f]{64}");

            assertThat(AuditService.chainHash(c.previousHash(), c.entry(c.compact())))
                    .as("chain hash of %s", c.name())
                    .isEqualTo(c.chainHash());
        }
    }

    @Test
    void theVerifierFindsNothingInAChainStoredAsJsonbText() {
        List<AuditEntry> rows = new ArrayList<>();
        for (GoldenCase c : corpus) {
            if (!c.divergent()) {
                rows.add(c.storedRow(rows.size() + 1L));
            }
        }

        AuditIntegrityReport report = verifierOver(rows).verify();

        assertThat(report.findings()).isEmpty();
        assertThat(report.intact()).isTrue();
        assertThat(report.rowsChecked()).isEqualTo(16);
    }

    @Test
    void aKnownDivergentCaseReadsBackAsOtherBytesAndIsReportedAsAHashMismatch() throws Exception {
        for (GoldenCase c : corpus) {
            if (!c.divergent()) {
                continue;
            }
            String reread = mapper.writeValueAsString(mapper.readValue(c.jsonb(), Object.class));

            assertThat(reread).as("re-read text of %s", c.name()).isEqualTo(c.reserialized());
            assertThat(reread)
                    .as("%s no longer diverges: move it to the chain", c.name())
                    .isNotEqualTo(c.compact());
            assertThat(verifierOver(List.of(c.storedRow(1L))).verify().findings())
                    .as("verifier findings for %s", c.name())
                    .singleElement()
                    .satisfies(f -> assertThat(f.type()).isEqualTo(FindingType.HASH_MISMATCH));
        }
    }

    private AuditChainVerifier verifierOver(List<AuditEntry> rows) {
        AuditEntryRepository repository = mock(AuditEntryRepository.class);
        when(repository.findBySeqGreaterThanOrderBySeqAsc(anyLong(), any(Pageable.class)))
                .thenAnswer(inv -> {
                    long afterSeq = inv.getArgument(0);
                    return rows.stream().filter(r -> r.getSeq() > afterSeq).toList();
                });
        when(repository.findRetentionCheckpointHashForFirstSurvivingSeq(anyLong()))
                .thenReturn(Optional.empty());
        return new AuditChainVerifier(repository, mapper);
    }

    /** Reads the corpus; {@code mapper} turns each input into the plain maps and lists the app would build. */
    static List<GoldenCase> loadCorpus(ObjectMapper mapper) {
        try (InputStream in = AuditPayloadGoldenCorpusTest.class.getResourceAsStream("/audit-golden/corpus.json")) {
            List<GoldenCase> cases = new ArrayList<>();
            for (JsonNode n : mapper.readTree(in).get("cases")) {
                cases.add(new GoldenCase(
                        n.get("name").asText(),
                        text(n, "knownDivergent"),
                        n.get("input").isNull() ? null : mapper.treeToValue(n.get("input"), Object.class),
                        text(n, "compact"),
                        text(n, "jsonb"),
                        text(n, "reserialized"),
                        n.get("entry"),
                        n.get("previousHash").asText(),
                        n.get("chainHash").asText()));
            }
            return cases;
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    private static String text(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return value == null || value.isNull() ? null : value.asText();
    }

    /**
     * One frozen case. {@code compact} is what {@link AuditService} hashed, {@code jsonb} is what
     * Postgres hands back, {@code reserialized} (divergent cases only) is what the verifier makes
     * of that.
     */
    record GoldenCase(
            String name,
            String knownDivergent,
            Object input,
            String compact,
            String jsonb,
            String reserialized,
            JsonNode entryFields,
            String previousHash,
            String chainHash) {

        boolean divergent() {
            return knownDivergent != null;
        }

        @SuppressWarnings("unchecked")
        Map<String, Object> canonicalInput() {
            return AuditService.canonicalizePayload((Map<String, Object>) input);
        }

        AuditEntry entry(String payload) {
            JsonNode e = entryFields;
            return new AuditEntry(
                    UUID.fromString(e.get("id").asText()),
                    e.get("correlationId").asText(),
                    e.get("actor").asText(),
                    Instant.parse(e.get("ts").asText()),
                    e.get("engineId").asText(),
                    text(e, "tenantId"),
                    text(e, "instanceId"),
                    e.get("action").asText(),
                    text(e, "reason"),
                    text(e, "ticketId"),
                    payload,
                    e.get("breakGlass").asBoolean());
        }

        /** The row as a reader gets it from Postgres: jsonb text as payload, the frozen hash stored. */
        AuditEntry storedRow(long seq) {
            AuditEntry row = entry(jsonb);
            row.setSeq(seq);
            row.setChainHash(chainHash);
            return row;
        }
    }
}
