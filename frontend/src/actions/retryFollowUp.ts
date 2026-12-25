// What happened after a retry (#850), decided from a LATER read of the job lanes and the
// vitals — never from the retry call, and never written back to the audit row.
import type { InstanceJobs } from '../api/model'
import { JOB_LANES } from '../api/model'

export type RetryFollowUp = { kind: 'failed-again'; failureTime: string } | { kind: 'completed' }

/**
 * null = not known yet. The job back in dead-letter only counts as "failed again" when the
 * instance's failure time is LATER than the moment the retry was sent: right after the click
 * the lanes still show the old failure. A job waiting in another lane is not an answer; a job
 * in no lane has run.
 */
export function retryFollowUp(
  retry: { sentAt: string; jobId: string | undefined },
  jobs: InstanceJobs | undefined,
  whyStuck: { failureTime?: string } | undefined,
): RetryFollowUp | null {
  if (jobs === undefined || retry.jobId === undefined) return null
  const lane = JOB_LANES.find((id) => (jobs[id] ?? []).some((job) => job.id === retry.jobId))
  if (lane === undefined) return { kind: 'completed' }
  const failureTime = whyStuck?.failureTime
  if (lane !== 'deadLetter' || failureTime === undefined) return null
  return Date.parse(failureTime) > Date.parse(retry.sentAt)
    ? { kind: 'failed-again', failureTime }
    : null
}
