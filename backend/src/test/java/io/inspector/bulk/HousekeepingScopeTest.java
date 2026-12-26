package io.inspector.bulk;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatNoException;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.intThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import io.inspector.audit.AuditService;
import io.inspector.audit.ProtectedDefinitionRepository;
import io.inspector.client.CaseInstancePage;
import io.inspector.client.CmmnApiClient;
import io.inspector.client.CmmnRecords;
import io.inspector.client.ProcessApiClient;
import io.inspector.client.ProcessInstancePage;
import io.inspector.client.ProcessInstanceRecords;
import io.inspector.config.InspectorProperties;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.config.InspectorProperties.EngineEnvironment;
import io.inspector.registry.EngineRegistry;
import io.inspector.security.RbacAuthorizer;
import io.inspector.support.TestEngines;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.stubbing.Answer;
import org.springframework.security.authentication.TestingAuthenticationToken;
import org.springframework.security.core.Authentication;

/**
 * #993: the preview names what each engine loses, and the guards stay tied to the engines in
 * scope. The engine pages are stubs: whether an engine honors {@code businessKeyLike} was measured
 * on real ones (docs/reviews/HOUSEKEEPING-WIRE-SHAPE-2026-10-22.md), the service must hold either way.
 */
class HousekeepingScopeTest {

    private static final String BEFORE = "2020-06-01T00:00:00Z";
    private static final int CAP = BulkJob.FILTER_ITEM_CAP;

    private final EngineConfig dev = TestEngines.builder("dev", "http://localhost:1")
            .name("Orders DEV")
            .environment(EngineEnvironment.DEV)
            .build();
    private final EngineConfig prod = TestEngines.builder("prod", "http://localhost:2")
            .name("Orders PROD")
            .environment(EngineEnvironment.PROD)
            .build();
    private final ProcessApiClient flowable = mock(ProcessApiClient.class);
    private final CmmnApiClient cmmn = mock(CmmnApiClient.class);
    private final BulkJobService bulk = mock(BulkJobService.class);
    private final RbacAuthorizer rbac = mock(RbacAuthorizer.class);
    private final Authentication admin = new TestingAuthenticationToken("admin", "n/a", "ROLE_ADMIN");
    private final HousekeepingService service = service("");

    @BeforeEach
    void adminEverywhere() {
        when(rbac.hasRoleOn(any(), any(), any())).thenReturn(true);
        holds(dev);
        holds(prod);
    }

    @Test
    void countsPerEngineAndFlagsProductionOnlyWhenAProductionCaseMatches() {
        holds(dev, "a-1", "a-2");

        BulkDtos.HistoryPreview preview = service.preview(whole("order"), admin);

        assertThat(preview.perEngine())
                .containsExactly(
                        new BulkDtos.HistoryEngineCount("dev", "Orders DEV", "dev", 2),
                        new BulkDtos.HistoryEngineCount("prod", "Orders PROD", "prod", 0));
        assertThat(preview.prodMatched()).isFalse();
        assertThat(preview.prodInScope()).isTrue();
    }

    @Test
    void flagsProductionWhenAProductionCaseMatches() {
        holds(dev, "a-1");
        holds(prod, "a-1");

        BulkDtos.HistoryPreview preview = service.preview(whole("order"), admin);

        assertThat(preview.prodMatched()).isTrue();
        assertThat(preview.count()).isEqualTo(2);
    }

    @Test
    void stillAsksForTheCountWhenAProductionEngineIsInScopeWithoutAMatch() {
        holds(dev, "a-1");

        assertThatThrownBy(() -> service.submit(whole("order"), admin))
                .isInstanceOf(io.inspector.action.GuardRefusedException.class)
                .hasMessageContaining("type the count (1)");
        verify(bulk, never()).submitHousekeeping(any(), any(), any(), any());
    }

    @Test
    void stillNeedsADefinitionKeyWhenAProductionEngineIsInScopeWithoutAMatch() {
        holds(dev, "a-1");

        assertThatThrownBy(() -> service.preview(whole(null), admin))
                .hasMessageContaining("definition key is required");
    }

    @Test
    void theSampleNamesBusinessKeyIdAndEngineOfTheFirstTwenty() {
        holds(dev, IntStream.range(0, 21).mapToObj(i -> "k-" + i).toArray(String[]::new));

        BulkDtos.HistoryPreview preview = service.preview(whole("order"), admin);

        assertThat(preview.count()).isEqualTo(21);
        assertThat(preview.sample()).hasSize(20);
        assertThat(preview.sample().getFirst()).isEqualTo(new BulkDtos.HistorySample("dev", "dev-0", "k-0"));
        assertThat(preview.sample().getLast()).isEqualTo(new BulkDtos.HistorySample("dev", "dev-19", "k-19"));
    }

    @Test
    void anExactKeyKeepsOnlyThatKeyWhateverTheEngineReturns() {
        holds(dev, "old-1", "OLD-1", "old-10");

        BulkDtos.HistoryPreview preview = service.preview(keyed("old-1", null), admin);

        assertThat(preview.sample()).containsExactly(new BulkDtos.HistorySample("dev", "dev-0", "old-1"));
        verify(flowable)
                .listFinishedProcesses(eq(dev), any(), eq("order"), eq("old-1"), eq(null), any(), anyInt(), anyInt());
    }

    @Test
    void aKeyStartIsSentAsALikeFilterAndCheckedOnEveryRow() {
        // An engine that ignores businessKeyLike answers with everything (6.3 processes, 6.8 cases).
        holds(dev, "old-1", "keep-1", "xold-2", "old-3");

        BulkDtos.HistoryPreview preview = service.preview(keyed("old-", true), admin);

        assertThat(preview.count()).isEqualTo(2);
        assertThat(preview.sampleIds()).containsExactly("dev-0", "dev-3");
        verify(flowable)
                .listFinishedProcesses(eq(dev), any(), eq("order"), eq(null), eq("old-%"), any(), anyInt(), anyInt());
    }

    @Test
    void aKeyStartIsCheckedOnCasesToo() {
        when(cmmn.listFinishedCases(any(), any(), any(), any(), any(), any(), anyInt(), anyInt()))
                .thenReturn(CaseInstancePage.empty());
        when(cmmn.listFinishedCases(eq(dev), any(), any(), eq(null), eq("old-%"), any(), anyInt(), anyInt()))
                .thenReturn(CmmnRecords.casePage(
                        List.of(
                                Map.of("id", "c1", "businessKey", "old-1", "endTime", "2020-01-01T00:00:00Z"),
                                Map.of("id", "c2", "businessKey", "keep-1", "endTime", "2020-01-01T00:00:00Z")),
                        2));

        BulkDtos.HistoryPreview preview = service.preview(
                new BulkDtos.HistoryDeleteRequest("cmmn", null, "order", null, "old-", BEFORE, null, null, null, true),
                admin);

        assertThat(preview.sampleIds()).containsExactly("c1");
    }

    @Test
    void aHoldOnAKeyTheFilterLeavesOutDoesNotRefuse() {
        holds(dev, "old-1", "legal-1");

        assertThatNoException().isThrownBy(() -> service("legal-*").preview(keyed("old-", true), admin));
        assertThatThrownBy(() -> service("old-*").preview(keyed("old-", true), admin))
                .hasMessageContaining("hold");
    }

    @Test
    void anEngineThatIgnoresTheKeyStartIsNotReadPastTheCap() {
        String[] keys = IntStream.range(0, CAP + 200).mapToObj(i -> "keep-" + i).toArray(String[]::new);
        holds(dev, keys);

        BulkDtos.HistoryPreview preview = service.preview(keyed("old-", true), admin);

        assertThat(preview.capped()).isTrue();
        assertThatThrownBy(() -> service.submit(counted(keyed("old-", true), 0), admin))
                .hasMessageContaining("Narrow the definition");
        verify(flowable, never())
                .listFinishedProcesses(
                        eq(dev), any(), any(), any(), any(), any(), intThat(start -> start > CAP), anyInt());
    }

    @Test
    void exactlyTheCapIsNotCapped() {
        holds(dev, IntStream.range(0, CAP).mapToObj(i -> "k-" + i).toArray(String[]::new));

        BulkDtos.HistoryPreview preview = service.preview(whole("order"), admin);

        assertThat(preview.count()).isEqualTo(CAP);
        assertThat(preview.capped()).isFalse();
    }

    @Test
    void aFullFirstEngineDoesNotHideTheMatchesOfTheNextOne() {
        holds(dev, IntStream.range(0, CAP).mapToObj(i -> "k-" + i).toArray(String[]::new));
        holds(prod, "p-1");

        BulkDtos.HistoryPreview preview = service.preview(whole("order"), admin);

        assertThat(preview.capped()).isTrue();
    }

    @Test
    void theAuditRecordsTheBusinessKeyFilter() {
        holds(dev, "old-1");

        service.submit(counted(keyed("old-", true), 1), admin);

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, Object>> payload = ArgumentCaptor.forClass(Map.class);
        verify(bulk).submitHousekeeping(any(), any(), payload.capture(), any());
        assertThat(payload.getValue())
                .containsEntry("definitionKey", "order")
                .containsEntry("businessKey", "old-")
                .containsEntry("businessKeyPrefix", true);
    }

    /** The engine holds these finished rows, ids {@code <engine>-<index>}, and ignores every key filter. */
    private void holds(EngineConfig engine, String... keys) {
        List<Map<String, Object>> rows = new ArrayList<>();
        for (int i = 0; i < keys.length; i++) {
            rows.add(Map.of("id", engine.id() + "-" + i, "businessKey", keys[i], "endTime", "2020-01-01T00:00:00Z"));
        }
        Answer<ProcessInstancePage> pages = call -> {
            int start = call.getArgument(6);
            int size = call.getArgument(7);
            List<Map<String, Object>> page =
                    rows.subList(Math.min(start, rows.size()), Math.min(start + size, rows.size()));
            return new ProcessInstancePage(ProcessInstanceRecords.instances(page), rows.size(), start, page.size());
        };
        when(flowable.listFinishedProcesses(eq(engine), any(), any(), any(), any(), any(), anyInt(), anyInt()))
                .thenAnswer(pages);
    }

    private HousekeepingService service(String heldBusinessKeys) {
        return new HousekeepingService(
                flowable,
                cmmn,
                bulk,
                new EngineRegistry(new InspectorProperties(null, null, null, null, List.of(dev, prod))),
                rbac,
                mock(ProtectedDefinitionRepository.class),
                mock(AuditService.class),
                "",
                heldBusinessKeys);
    }

    /** No engine list: every registered engine, as the page asks. */
    private static BulkDtos.HistoryDeleteRequest whole(String definitionKey) {
        return new BulkDtos.HistoryDeleteRequest(
                "bpmn", null, definitionKey, null, null, BEFORE, "retention run OPS-42", null, null, null);
    }

    private static BulkDtos.HistoryDeleteRequest keyed(String businessKey, Boolean prefix) {
        return new BulkDtos.HistoryDeleteRequest(
                "bpmn", null, "order", null, businessKey, BEFORE, "retention run OPS-42", null, null, prefix);
    }

    private static BulkDtos.HistoryDeleteRequest counted(BulkDtos.HistoryDeleteRequest r, int count) {
        return new BulkDtos.HistoryDeleteRequest(
                r.scope(),
                r.engineIds(),
                r.definitionKey(),
                r.definitionVersion(),
                r.businessKey(),
                r.finishedBefore(),
                r.reason(),
                r.ticketId(),
                count,
                r.businessKeyPrefix());
    }
}
