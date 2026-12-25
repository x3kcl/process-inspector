package io.inspector.migration;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.inspector.migration.ActivityDiffEntry.Status;
import io.inspector.migration.CohortFindingAggregator.Instance;
import io.inspector.migration.MigrationFinding.Code;
import io.inspector.migration.MigrationFinding.Severity;
import io.inspector.surgery.BpmnStructure;
import io.inspector.surgery.BpmnStructure.LoopCharacteristics;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;

/**
 * Rung 1 (#970): the {@code MULTI_INSTANCE_CHANGED} finding. Calibrated by hand on flowable-rest
 * 6.8.0, 7.1.0, 7.2.0 and 8.0.0 (2026-12-25, INSTANCE-MIGRATION.md §14.13), every case several
 * times on a warm engine: 7.1, 7.2 and 8.0 react to three differences on an active multi-instance
 * activity, and only to these: multi-instance added or removed, the sequential flag, the loop
 * cardinality. A changed collection expression or completion condition made no difference there
 * and is deliberately not compared.
 *
 * <p>The finding is advice. It never blocks: on 7.x/8.0 the engine itself rejects atomically, and
 * on 6.8, which answers the same migrate differently from one attempt to the next, the operator
 * must read the wording.
 */
class MultiInstanceChangeFindingTest {

    private static final LoopCharacteristics PARALLEL_3 = new LoopCharacteristics(false, "3");
    private static final LoopCharacteristics PARALLEL_5 = new LoopCharacteristics(false, "5");
    private static final LoopCharacteristics SEQUENTIAL_3 = new LoopCharacteristics(true, "3");
    private static final LoopCharacteristics PARALLEL_BY_COLLECTION = new LoopCharacteristics(false, null);

    /* ------------------------------- the predicate ------------------------------- */

    @Test
    void parallelToSequentialWarnsAndNamesTheUpstreamBug() {
        ActivityDiffEntry work = only(diff(task(PARALLEL_3), task(SEQUENTIAL_3)));

        assertThat(codes(work)).containsExactly(Code.MULTI_INSTANCE_CHANGED);
        MigrationFinding finding = work.findings().get(0);
        assertThat(finding.severity()).isEqualTo(Severity.WARNING);
        assertThat(finding.activityId()).isEqualTo("work");
        assertThat(finding.detail())
                .contains("parallel, cardinality 3")
                .contains("sequential, cardinality 3")
                .contains("#4360");
        // Advisory: the mapping machinery is untouched and nothing blocks.
        assertThat(work.status()).isEqualTo(Status.AUTO_MAPPED);
        assertThat(work.toActivityId()).isEqualTo("work");
        assertThat(work.isBlocker()).isFalse();
        assertThat(work.isWarning()).isTrue();
    }

    @Test
    void sequentialToParallelWarnsToo() {
        assertThat(codes(only(diff(task(SEQUENTIAL_3), task(PARALLEL_3)))))
                .containsExactly(Code.MULTI_INSTANCE_CHANGED);
    }

    @Test
    void aChangedCardinalityWarnsAndSaysThat68RecreatesTheInstances() {
        MigrationFinding finding = onlyFinding(diff(task(PARALLEL_3), task(PARALLEL_5)));

        assertThat(finding.code()).isEqualTo(Code.MULTI_INSTANCE_CHANGED);
        assertThat(finding.severity()).isEqualTo(Severity.WARNING);
        assertThat(finding.detail())
                .contains("parallel, cardinality 3")
                .contains("parallel, cardinality 5")
                .contains("#4360")
                .contains("6.8");
    }

    @Test
    void cardinalityToCollectionDrivenWarns() {
        MigrationFinding finding = onlyFinding(diff(task(PARALLEL_3), task(PARALLEL_BY_COLLECTION)));

        assertThat(finding.code()).isEqualTo(Code.MULTI_INSTANCE_CHANGED);
        assertThat(finding.detail()).contains("parallel, cardinality 3").contains("parallel, by collection");
    }

    @Test
    void multiInstanceRemovedWarns() {
        MigrationFinding finding = onlyFinding(diff(task(PARALLEL_3), task(null)));

        assertThat(finding.code()).isEqualTo(Code.MULTI_INSTANCE_CHANGED);
        assertThat(finding.severity()).isEqualTo(Severity.WARNING);
        assertThat(finding.detail())
                .contains("parallel, cardinality 3")
                .contains("not multi-instance")
                .contains("#4360");
    }

    @Test
    void multiInstanceAddedWarnsThatOneTokenBecomesAFullRun_withoutBlamingTheUpstreamBug() {
        MigrationFinding finding = onlyFinding(diff(task(null), task(PARALLEL_3)));

        assertThat(finding.code()).isEqualTo(Code.MULTI_INSTANCE_CHANGED);
        assertThat(finding.severity()).isEqualTo(Severity.WARNING);
        // Measured on all four versions: accepted, and the single token becomes a whole run.
        assertThat(finding.detail())
                .contains("not multi-instance")
                .contains("parallel, cardinality 3")
                .contains("the one live token becomes a full multi-instance run")
                .doesNotContain("#4360");
    }

    @Test
    void anUnchangedMultiInstanceActivityCarriesNoFinding() {
        for (LoopCharacteristics same : List.of(PARALLEL_3, SEQUENTIAL_3, PARALLEL_BY_COLLECTION)) {
            ActivityDiffEntry work = only(diff(task(same), task(same)));

            assertThat(work.findings()).as("%s", same).isEmpty();
            assertThat(work.status()).isEqualTo(Status.AUTO_MAPPED);
        }
    }

    @Test
    void anActivityThatIsMultiInstanceInNeitherVersionCarriesNoFinding() {
        assertThat(only(diff(task(null), task(null))).findings()).isEmpty();
    }

    /* --------------------------- interplay with the ladder --------------------------- */

    @Test
    void anUnmappedMultiInstanceActivityKeepsOnlyItsBlocker() {
        // Nothing is mapped, so there is no target setup to compare with.
        List<ActivityDiffEntry> diff = MigrationDiff.diff(
                model(Map.of("work", task(PARALLEL_3))),
                model(Map.of("other", task(SEQUENTIAL_3))),
                List.of("work"),
                List.of());

        assertThat(codes(only(diff))).containsExactly(Code.UNMAPPED_ACTIVE_ACTIVITY);
    }

    @Test
    void anOperatorMappingIsComparedAgainstTheActivityItPointsTo() {
        List<ActivityDiffEntry> changed = MigrationDiff.diff(
                model(Map.of("work", task(PARALLEL_3))),
                model(Map.of("renamed", task(SEQUENTIAL_3))),
                List.of("work"),
                List.of(MigrationMapping.oneToOne("work", "renamed")));
        List<ActivityDiffEntry> same = MigrationDiff.diff(
                model(Map.of("work", task(PARALLEL_3))),
                model(Map.of("renamed", task(PARALLEL_3))),
                List.of("work"),
                List.of(MigrationMapping.oneToOne("work", "renamed")));

        assertThat(only(changed).status()).isEqualTo(Status.MAPPED_BY_OVERRIDE);
        assertThat(codes(only(changed))).containsExactly(Code.MULTI_INSTANCE_CHANGED);
        assertThat(only(same).findings()).isEmpty();
    }

    @Test
    void aTypeChangeKeepsItsOwnFindingFirst() {
        List<ActivityDiffEntry> diff = MigrationDiff.diff(
                model(Map.of("work", new Node("userTask", PARALLEL_3))),
                model(Map.of("work", new Node("serviceTask", SEQUENTIAL_3))),
                List.of("work"),
                List.of());

        assertThat(only(diff).status()).isEqualTo(Status.TYPE_CHANGED);
        assertThat(codes(only(diff))).containsExactly(Code.TYPE_CHANGED_SAME_ID, Code.MULTI_INSTANCE_CHANGED);
    }

    @Test
    void fourExecutionsOnOneMultiInstanceActivityGiveOneFinding() {
        // A parallel run is one root execution plus one per instance, all on the same activity id.
        List<ActivityDiffEntry> diff = MigrationDiff.diff(
                model(Map.of("work", task(PARALLEL_3))),
                model(Map.of("work", task(SEQUENTIAL_3))),
                List.of("work", "work", "work", "work"),
                List.of());

        assertThat(diff).hasSize(1);
        assertThat(codes(diff.get(0))).containsExactly(Code.MULTI_INSTANCE_CHANGED);
    }

    @Test
    void inACohortItCountsAsAWarningAndStaysExecutable() {
        List<MigrationFinding> findings =
                only(diff(task(PARALLEL_3), task(SEQUENTIAL_3))).findings();

        CohortFindingAggregator.Result result =
                CohortFindingAggregator.aggregate(List.of(new Instance("i1", findings)));

        assertThat(result.warningCount()).isEqualTo(1);
        assertThat(result.blockerCount()).isZero();
        assertThat(result.executableIds()).containsExactly("i1");
        assertThat(result.codeCounts()).containsExactly(Map.entry("MULTI_INSTANCE_CHANGED", 1));
    }

    /* ---------------- the real /model JSON (recorded from flowable-rest 8.0.0) ---------------- */

    @Test
    void theLoopSettingsAreReadFromTheEnginesModelJson() throws IOException {
        assertThat(recorded("parallel3").loopCharacteristicsOf("work")).contains(PARALLEL_3);
        assertThat(recorded("sequential3").loopCharacteristicsOf("work")).contains(SEQUENTIAL_3);
        assertThat(recorded("none").loopCharacteristicsOf("work")).isEmpty();
        assertThat(recorded("parallel3").loopCharacteristicsOf("start")).isEmpty();
        assertThat(recorded("parallel3").loopCharacteristicsOf("no-such-activity"))
                .isEmpty();
    }

    @Test
    void twoRecordedVersionsOfOneProcessYieldTheFindingEndToEnd() throws IOException {
        List<ActivityDiffEntry> diff = MigrationDiff.diff(
                MigrationDiff.of(recorded("parallel3")),
                MigrationDiff.of(recorded("sequential3")),
                List.of("work", "work", "work", "work"),
                List.of());

        assertThat(diff).hasSize(1);
        assertThat(codes(diff.get(0))).containsExactly(Code.MULTI_INSTANCE_CHANGED);
        assertThat(MigrationDiff.diff(
                                MigrationDiff.of(recorded("parallel3")),
                                MigrationDiff.of(recorded("parallel3")),
                                List.of("work"),
                                List.of())
                        .get(0)
                        .findings())
                .isEmpty();
    }

    /* ------------------------------------------------------------------------------------ */

    private record Node(String type, LoopCharacteristics loop) {}

    private static Node task(LoopCharacteristics loop) {
        return new Node("userTask", loop);
    }

    private static List<ActivityDiffEntry> diff(Node source, Node target) {
        return MigrationDiff.diff(
                model(Map.of("work", source)), model(Map.of("work", target)), List.of("work"), List.of());
    }

    private static MigrationDiff.ModelView model(Map<String, Node> nodes) {
        return new MigrationDiff.ModelView() {
            @Override
            public boolean has(String id) {
                return nodes.containsKey(id);
            }

            @Override
            public String typeOf(String id) {
                return nodes.containsKey(id) ? nodes.get(id).type() : null;
            }

            @Override
            public String nameOf(String id) {
                return id;
            }

            @Override
            public List<String> nestingPath(String id) {
                return List.of();
            }

            @Override
            public Optional<String> multiInstanceScopeOf(String id) {
                return loopCharacteristicsOf(id).map(loop -> id);
            }

            @Override
            public Optional<LoopCharacteristics> loopCharacteristicsOf(String id) {
                return Optional.ofNullable(nodes.get(id)).map(Node::loop);
            }
        };
    }

    private static ActivityDiffEntry only(List<ActivityDiffEntry> diff) {
        assertThat(diff).hasSize(1);
        return diff.get(0);
    }

    private static MigrationFinding onlyFinding(List<ActivityDiffEntry> diff) {
        assertThat(only(diff).findings()).hasSize(1);
        return diff.get(0).findings().get(0);
    }

    private static List<Code> codes(ActivityDiffEntry entry) {
        return entry.findings().stream().map(MigrationFinding::code).toList();
    }

    @SuppressWarnings("unchecked")
    private static BpmnStructure recorded(String name) throws IOException {
        try (InputStream model = resource("/migration/mi-probe-" + name + "-model.json");
                InputStream xml = resource("/migration/mi-probe-" + name + ".bpmn20.xml")) {
            return BpmnStructure.parse(
                    new ObjectMapper().readValue(model, Map.class),
                    new String(xml.readAllBytes(), StandardCharsets.UTF_8));
        }
    }

    private static InputStream resource(String path) {
        InputStream in = MultiInstanceChangeFindingTest.class.getResourceAsStream(path);
        assertThat(in).as("test resource %s", path).isNotNull();
        return in;
    }
}
