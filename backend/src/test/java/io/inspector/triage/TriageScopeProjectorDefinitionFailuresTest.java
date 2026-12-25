package io.inspector.triage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import io.inspector.dto.TriageDashboardResponse;
import io.inspector.dto.TriageDashboardResponse.DefinitionFailure;
import io.inspector.dto.TriageDashboardResponse.PerEngineTriage;
import io.inspector.security.ReadScopeGate;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.springframework.security.core.Authentication;

/**
 * P-34a (#912): read scoping of the per-definition failures (R-SAFE-17). A caller sees the
 * failures of the engines they can read; another engine's definitions are dropped.
 */
class TriageScopeProjectorDefinitionFailuresTest {

    private static final List<DefinitionFailure> ON_A =
            List.of(new DefinitionFailure("orderFlow", 3, 2, "2026-11-10T07:00:00Z"));
    private static final List<DefinitionFailure> ON_B =
            List.of(new DefinitionFailure("secretFlow", 1, 9, "2026-11-01T07:00:00Z"));

    private final ReadScopeGate gate = mock(ReadScopeGate.class);
    private final Authentication auth = mock(Authentication.class);
    private final TriageScopeProjector projector = new TriageScopeProjector(gate);

    private static TriageDashboardResponse dashboard(Map<String, List<DefinitionFailure>> definitionFailures) {
        PerEngineTriage ok = new PerEngineTriage(true, null, null, null, false);
        return new TriageDashboardResponse(
                "2026-11-12T08:00:00Z",
                List.of(),
                Map.of(),
                Map.of(),
                List.of(),
                Map.of("engine-a", ok, "engine-b", ok),
                definitionFailures);
    }

    @Test
    void dropsTheDefinitionFailuresOfAnEngineOutsideTheReadScope() {
        when(gate.readableEngineIds(auth)).thenReturn(Set.of("engine-a"));

        TriageDashboardResponse projected =
                projector.project(dashboard(Map.of("engine-a", ON_A, "engine-b", ON_B)), auth);

        assertThat(projected.definitionFailures()).containsOnlyKeys("engine-a");
        assertThat(projected.definitionFailures().get("engine-a")).isEqualTo(ON_A);
    }

    @Test
    void keepsADashboardWithoutDefinitionFailuresWithoutThem() {
        when(gate.readableEngineIds(auth)).thenReturn(Set.of("engine-a"));

        TriageDashboardResponse projected = projector.project(dashboard(null), auth);

        assertThat(projected.definitionFailures()).isNull();
        assertThat(projected.perEngine()).containsOnlyKeys("engine-a");
    }
}
