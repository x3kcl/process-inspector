package io.inspector.registry;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import io.inspector.client.DmnApiClient;
import io.inspector.client.EngineInfoRecord;
import io.inspector.client.ProcessApiClient;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.dto.EngineDto;
import io.inspector.snapshot.SnapshotCountRepository;
import io.inspector.snapshot.StartByKeyRepository;
import io.inspector.support.TestEngines;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

/**
 * Rung 1: the probe reports how long it took and when the engine last answered a whole probe. The last
 * success must outlive unreachable cycles, where the checked-at time moves on.
 */
class EngineHealthProbeTimingTest {

    private static final Instant T0 = Instant.parse("2026-12-25T10:00:00Z");

    private final ProcessApiClient flowable = mock(ProcessApiClient.class);
    private final EngineRegistry registry = mock(EngineRegistry.class);
    private final MutableClock clock = new MutableClock(T0);
    private final EngineConfig engine = TestEngines.engine("eng", "http://localhost:1");
    private EngineHealthService service;

    @BeforeEach
    void setUp() {
        when(registry.all()).thenReturn(List.of(engine));
        answersAfter(Duration.ofMillis(250));
        service = new EngineHealthService(
                registry,
                flowable,
                mock(DmnApiClient.class),
                clock,
                mock(SnapshotCountRepository.class),
                mock(StartByKeyRepository.class));
    }

    private void answersAfter(Duration took) {
        when(flowable.engineInfo(any(), any())).thenAnswer(call -> {
            clock.advance(took);
            return new EngineInfoRecord("flowable", "7.1.0");
        });
    }

    private void refusesAfter(Duration took) {
        when(flowable.engineInfo(any(), any())).thenAnswer(call -> {
            clock.advance(took);
            throw new IllegalStateException("connection refused");
        });
    }

    @Test
    void aSuccessfulProbeCarriesItsDurationAndBecomesTheLastSuccess() {
        EngineHealth health = service.probeTimed(engine);

        assertThat(health.reachable()).isTrue();
        assertThat(health.probeDurationMs()).isEqualTo(250L);
        assertThat(health.lastSuccessEpochMs()).isEqualTo(T0.plusMillis(250).toEpochMilli());
        assertThat(health.lastSuccessEpochMs()).isEqualTo(health.checkedAtEpochMs());
    }

    @Test
    void theLastSuccessSurvivesUnreachableCyclesWhileCheckedAtMovesOn() {
        Long firstSuccess = service.probeTimed(engine).lastSuccessEpochMs();
        assertThat(firstSuccess).isEqualTo(T0.plusMillis(250).toEpochMilli());
        clock.advance(Duration.ofSeconds(30));
        refusesAfter(Duration.ofMillis(40));

        EngineHealth down = service.probeTimed(engine);
        clock.advance(Duration.ofSeconds(30));
        EngineHealth stillDown = service.probeTimed(engine);

        assertThat(down.reachable()).isFalse();
        assertThat(down.probeDurationMs()).isEqualTo(40L);
        assertThat(down.lastSuccessEpochMs()).isEqualTo(firstSuccess);
        assertThat(stillDown.lastSuccessEpochMs()).isEqualTo(firstSuccess);
        assertThat(stillDown.checkedAtEpochMs()).isGreaterThan(firstSuccess + 60_000);
    }

    @Test
    void aLaterSuccessReplacesTheLastSuccess() {
        service.probeTimed(engine);
        clock.advance(Duration.ofSeconds(30));

        EngineHealth second = service.probeTimed(engine);

        assertThat(second.lastSuccessEpochMs())
                .isEqualTo(T0.plusMillis(250).plusSeconds(30).plusMillis(250).toEpochMilli());
    }

    @Test
    void anEngineNeverReachedHasNoLastSuccess() {
        refusesAfter(Duration.ofMillis(10));

        EngineHealth health = service.probeTimed(engine);

        assertThat(health.reachable()).isFalse();
        assertThat(health.lastSuccessEpochMs()).isNull();
        assertThat(health.probeDurationMs()).isEqualTo(10L);
    }

    @Test
    void aReachableButDegradedProbeIsNotASuccess() {
        when(flowable.countJobs(any(), any(), any())).thenThrow(new IllegalStateException("read timed out"));

        EngineHealth health = service.probeTimed(engine);

        assertThat(health.reachable()).isTrue();
        assertThat(health.error()).contains("probe failed");
        assertThat(health.lastSuccessEpochMs()).isNull();
        assertThat(health.probeDurationMs()).isEqualTo(250L);
    }

    @Test
    void theScheduledCycleAndTheRegistryReprobePublishTheTimedResult() {
        service.probeAll();
        service.reprobe("eng");
        service.shutdown();

        ArgumentCaptor<EngineHealth> published = ArgumentCaptor.forClass(EngineHealth.class);
        verify(registry, org.mockito.Mockito.times(2)).updateHealth(eq("eng"), published.capture());
        assertThat(published.getAllValues())
                .extracting(EngineHealth::probeDurationMs)
                .containsExactly(250L, 250L);
        assertThat(published.getAllValues())
                .extracting(EngineHealth::lastSuccessEpochMs)
                .containsExactly(
                        T0.plusMillis(250).toEpochMilli(), T0.plusMillis(500).toEpochMilli());
    }

    @Test
    void theDtoCarriesBothFields() {
        EngineHealth health = service.probeTimed(engine);

        EngineDto dto = EngineDto.from(engine, health);

        assertThat(dto.probeDurationMs()).isEqualTo(250L);
        assertThat(dto.lastSuccessEpochMs()).isEqualTo(T0.plusMillis(250).toEpochMilli());
    }

    @Test
    void anEngineNotProbedYetHasNeitherField() {
        EngineDto dto = EngineDto.from(engine, EngineHealth.unknown());

        assertThat(dto.probeDurationMs()).isNull();
        assertThat(dto.lastSuccessEpochMs()).isNull();
    }

    private static final class MutableClock extends Clock {
        private final AtomicReference<Instant> now;

        MutableClock(Instant start) {
            this.now = new AtomicReference<>(start);
        }

        void advance(Duration d) {
            now.updateAndGet(i -> i.plus(d));
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now.get();
        }
    }
}
