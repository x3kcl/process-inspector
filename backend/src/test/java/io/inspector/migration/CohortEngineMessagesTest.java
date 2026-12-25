package io.inspector.migration;

import static org.assertj.core.api.Assertions.assertThat;

import io.inspector.migration.CohortFindingAggregator.EngineMessageGroup;
import io.inspector.migration.CohortFindingAggregator.EngineSummary;
import io.inspector.migration.CohortFindingAggregator.Instance;
import java.util.Arrays;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * Rung 1 (#969): folding the engine validator's per-instance messages into the cohort view. The
 * sentence shape is the one flowable-rest 8.0.0 really answers (wire/8.0/validate-migration-rejected.json):
 * it carries the instance's own id, so "identical" means identical once that id is masked.
 */
class CohortEngineMessagesTest {

    private static final String UNMAPPED =
            "Process instance (id:'%s') has a running Activity (id:'reviewTask') that is not mapped for"
                    + " migration (Or its Multi-Instance parent)";
    private static final String UNMAPPED_MASKED = String.format(UNMAPPED, "…");

    @Test
    void theSameSentenceOnThreeInstancesIsOneGroupOfThree() {
        EngineSummary summary = CohortFindingAggregator.engineSummary(List.of(
                validated("i1", unmapped("i1")), validated("i2", unmapped("i2")), validated("i3", unmapped("i3"))));

        assertThat(summary.validatedCount()).isEqualTo(3);
        assertThat(summary.messages()).containsExactly(new EngineMessageGroup(UNMAPPED_MASKED, 3));
    }

    @Test
    void onlyInstancesTheValidatorAnsweredForAreCounted() {
        EngineSummary summary = CohortFindingAggregator.engineSummary(List.of(
                validated("i1", "A", "B"),
                validated("i2", "A"),
                new Instance("i3", List.of(), null, null), // validator did not answer
                validated("i4"), // answered: nothing to report
                new Instance("i5", List.of(), "preview refused")));

        assertThat(summary.validatedCount()).isEqualTo(3);
        // Most instances first, then by text.
        assertThat(summary.messages()).containsExactly(new EngineMessageGroup("A", 2), new EngineMessageGroup("B", 1));
    }

    @Test
    void groupsOfEqualSizeAreOrderedByText() {
        EngineSummary summary = CohortFindingAggregator.engineSummary(
                List.of(validated("i1", "zebra", "apple"), validated("i2", "mango")));

        assertThat(summary.messages())
                .containsExactly(
                        new EngineMessageGroup("apple", 1),
                        new EngineMessageGroup("mango", 1),
                        new EngineMessageGroup("zebra", 1));
    }

    @Test
    void aSentenceRepeatedOnOneInstanceCountsThatInstanceOnce() {
        EngineSummary summary =
                CohortFindingAggregator.engineSummary(List.of(validated("i1", "A", "A"), validated("i2", "A")));

        assertThat(summary.messages()).containsExactly(new EngineMessageGroup("A", 2));
    }

    @Test
    void noValidatedInstanceMeansZeroAndNoGroups() {
        EngineSummary none = CohortFindingAggregator.engineSummary(
                List.of(new Instance("i1", List.of()), new Instance("i2", List.of(), null, null)));

        assertThat(none.validatedCount()).isZero();
        assertThat(none.messages()).isEmpty();
        assertThat(CohortFindingAggregator.engineSummary(List.of()).validatedCount())
                .isZero();
        assertThat(CohortFindingAggregator.engineSummary(null).messages()).isEmpty();
    }

    @Test
    void theOneValidatedInstanceIsCountedEvenWithNothingToReport() {
        EngineSummary summary = CohortFindingAggregator.engineSummary(List.of(validated("i1")));

        assertThat(summary.validatedCount()).isEqualTo(1);
        assertThat(summary.messages()).isEmpty();
    }

    private static Instance validated(String id, String... messages) {
        return new Instance(id, List.of(), null, Arrays.asList(messages));
    }

    private static String unmapped(String instanceId) {
        return String.format(UNMAPPED, instanceId);
    }
}
