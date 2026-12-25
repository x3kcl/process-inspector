package io.inspector.dto;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/**
 * Rung 1 — the #855 wire shape of {@code signatureGeneration}. The generated frontend contract
 * types it {@code signatureGeneration?:} (optional — absent, not null) and the SPA reads its
 * presence as "this link's signature generation is retired". An ordinary search must therefore
 * serialize WITHOUT the key; a present-but-null key turned every confirmed zero into the
 * retired-fingerprint empty state.
 */
class SearchResponseJsonTest {

    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void ordinarySearchOmitsTheSignatureGenerationKey() throws Exception {
        SearchResponse response = new SearchResponse(List.of(), Map.of(), Map.of(), List.of(), null);

        JsonNode tree = mapper.readTree(mapper.writeValueAsString(response));

        assertThat(tree.has("signatureGeneration")).isFalse();
        // The other nullable components keep their present-but-null wire shape.
        assertThat(tree.has("nextCursor")).isTrue();
        assertThat(tree.get("nextCursor").isNull()).isTrue();
        assertThat(tree.get("rows").isArray()).isTrue();
    }

    @Test
    void staleSignatureSearchCarriesTheNotice() throws Exception {
        SearchResponse response = new SearchResponse(
                List.of(),
                Map.of(),
                Map.of(),
                List.of(),
                null,
                null,
                false,
                null,
                new SearchResponse.SignatureGeneration(false, 1, 2, "retired generation v1"));

        JsonNode notice = mapper.readTree(mapper.writeValueAsString(response)).get("signatureGeneration");

        assertThat(notice).isNotNull();
        assertThat(notice.get("current").asBoolean()).isFalse();
        assertThat(notice.get("requestedAlgoVersion").asInt()).isEqualTo(1);
        assertThat(notice.get("currentAlgoVersion").asInt()).isEqualTo(2);
        assertThat(notice.get("reason").asText()).isEqualTo("retired generation v1");
    }

    @Test
    void presentationCopyKeepsTheKeyOmitted() throws Exception {
        SearchResponse response = new SearchResponse(List.of(), Map.of(), Map.of(), null, null)
                .withPresentation(List.of("status = FAILED"), "curl …");

        JsonNode tree = mapper.readTree(mapper.writeValueAsString(response));

        assertThat(tree.has("signatureGeneration")).isFalse();
        assertThat(tree.get("curl").asText()).isEqualTo("curl …");
    }
}
