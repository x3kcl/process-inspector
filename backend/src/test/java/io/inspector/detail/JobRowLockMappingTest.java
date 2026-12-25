package io.inspector.detail;

import static org.assertj.core.api.Assertions.assertThat;

import io.inspector.client.JobRecords;
import io.inspector.client.ProcessApiClient.JobLaneKind;
import io.inspector.dto.InstanceJobs.JobDto;
import java.util.HashMap;
import java.util.Map;
import org.junit.jupiter.api.Test;

/**
 * Rung 1: the job row keeps the executor lock (#952). The delete-job confirm warns from these
 * two fields that the instance stays locked until the lock expires (flowable-engine #4364).
 * Wire keys as in the 7.1 {@code /management/jobs} response; 6.8 does not send them.
 */
class JobRowLockMappingTest {

    @Test
    void aLockedJobCarriesItsOwnerAndExpiry() {
        Map<String, Object> job = new HashMap<>();
        job.put("id", "job-7");
        job.put("retries", 3);
        job.put("lockOwner", "node-a-4711");
        job.put("lockExpirationTime", "2026-12-25T10:15:00.000Z");

        JobDto dto = InstanceDetailService.jobRow(JobRecords.job(job), JobLaneKind.EXECUTABLE);

        assertThat(dto.id()).isEqualTo("job-7");
        assertThat(dto.lockOwner()).isEqualTo("node-a-4711");
        assertThat(dto.lockExpirationTime()).isEqualTo("2026-12-25T10:15:00.000Z");
    }

    @Test
    void anUnlockedJobKeepsBothNull() {
        Map<String, Object> job = new HashMap<>();
        job.put("id", "job-8");
        job.put("lockOwner", null); // 7.1 sends the key with null; 6.8 omits it
        job.put("lockExpirationTime", null);

        JobDto dto = InstanceDetailService.jobRow(JobRecords.job(job), JobLaneKind.EXECUTABLE);

        assertThat(dto.id()).isEqualTo("job-8");
        assertThat(dto.lockOwner()).isNull();
        assertThat(dto.lockExpirationTime()).isNull();
    }
}
