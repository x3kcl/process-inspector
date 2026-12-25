package io.inspector.detail;

import io.inspector.client.GuardedCaller.CallPriority;
import io.inspector.client.JobRecord;
import io.inspector.client.ProcessApiClient;
import io.inspector.client.ProcessApiClient.JobLaneKind;
import io.inspector.config.InspectorProperties.EngineConfig;
import io.inspector.detail.InstanceDetailService.Lanes;
import io.inspector.triage.ErrorSignatureNormalizer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * The root cause the why-stuck strip names (#960): the deepest cause of the ONE evidence
 * job's stacktrace and its simple class name. One extra engine read per stuck instance,
 * best-effort: a job that is gone, an engine error or an open breaker leaves both null and
 * the strip shows the first line only, never a failed vitals. Display only, never the
 * signature hash.
 */
record WhyStuckRootCause(String exceptionClass, String rootCause) {

    private static final Logger log = LoggerFactory.getLogger(WhyStuckRootCause.class);
    private static final WhyStuckRootCause UNKNOWN = new WhyStuckRootCause(null, null);

    static WhyStuckRootCause read(ProcessApiClient flowable, EngineConfig engine, Lanes lanes, JobRecord evidence) {
        if (evidence.id() == null) return UNKNOWN;
        String rootCause;
        try {
            rootCause = ErrorSignatureNormalizer.deepestCause(flowable.jobExceptionStacktrace(
                    engine, CallPriority.INTERACTIVE, laneOf(lanes, evidence), evidence.id()));
        } catch (Exception ex) {
            log.debug("Stacktrace leg unavailable on {}: {}", engine.id(), ex.toString());
            return UNKNOWN;
        }
        if (rootCause == null) return UNKNOWN;
        String qualified = ErrorSignatureNormalizer.normalize(rootCause).exceptionClass();
        return new WhyStuckRootCause(
                qualified == null ? null : qualified.substring(qualified.lastIndexOf('.') + 1), rootCause);
    }

    /** A retrying job is parked in the timer lane between attempts. */
    private static JobLaneKind laneOf(Lanes lanes, JobRecord evidence) {
        if (lanes.deadLetter().contains(evidence)) return JobLaneKind.DEADLETTER;
        return lanes.timers().contains(evidence) ? JobLaneKind.TIMER : JobLaneKind.EXECUTABLE;
    }
}
