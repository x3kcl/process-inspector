package io.inspector.audit;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.inspector.audit.AuditPayloadGoldenCorpusTest.GoldenCase;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;

/**
 * Issue #881, rung 4 for the golden corpus ({@link AuditPayloadGoldenCorpusTest}): the two things
 * the unit test has to take on trust. First, that the frozen jsonb text is what a REAL Postgres 16
 * returns for the frozen compact text. Second, that the {@link ObjectMapper} bean the application
 * wires (not a plain {@code new ObjectMapper()}) writes the same bytes, from the input and from
 * the stored jsonb text.
 *
 * <p>Same setup as {@link AuditIntegrityIT}: Testcontainers Postgres, {@code it-actions} profile
 * (the context boots without a reachable engine).
 */
@SpringBootTest(properties = "ENGINE_A_PASSWORD=test")
@ActiveProfiles("it-actions")
class AuditGoldenCorpusJsonbIT {

    private static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:16-alpine");

    static {
        POSTGRES.start();
    }

    @DynamicPropertySource
    static void datasource(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
    }

    @Autowired
    ObjectMapper mapper;

    @Autowired
    JdbcTemplate jdbc;

    @Test
    void postgresStoresEachCompactPayloadAsTheFrozenJsonbText() {
        for (GoldenCase c : payloadCases()) {
            String stored = jdbc.queryForObject("SELECT ?::jsonb::text", String.class, c.compact());

            assertThat(stored).as("jsonb text of %s", c.name()).isEqualTo(c.jsonb());
        }
    }

    @Test
    void theApplicationMapperWritesTheFrozenBytesFromTheInputAndFromTheStoredText() throws Exception {
        for (GoldenCase c : payloadCases()) {
            String fromInput = mapper.writeValueAsString(c.canonicalInput());
            String fromStored = mapper.writeValueAsString(mapper.readValue(c.jsonb(), Object.class));

            assertThat(fromInput).as("compact text of %s", c.name()).isEqualTo(c.compact());
            assertThat(fromStored)
                    .as("re-read text of %s", c.name())
                    .isEqualTo(c.divergent() ? c.reserialized() : c.compact());
        }
    }

    private List<GoldenCase> payloadCases() {
        List<GoldenCase> cases = AuditPayloadGoldenCorpusTest.loadCorpus(mapper).stream()
                .filter(c -> c.compact() != null)
                .toList();
        assertThat(cases).hasSize(19);
        return cases;
    }
}
