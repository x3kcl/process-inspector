// #850 (P-13a): what happened after a retry, read from a LATER poll of the job lanes and the
// vitals, never from the retry call itself. null means "not known yet" (keep polling).
import { describe, expect, it } from 'vitest'
import type { InstanceJobs } from '../api/model'
import { retryFollowUp } from './retryFollowUp'

const SENT_AT = '2026-12-25T10:45:37.000Z'
const RETRY = { sentAt: SENT_AT, jobId: 'job-1' }

function lanes(lane: keyof InstanceJobs | undefined): InstanceJobs {
  const jobs: InstanceJobs = { deadLetter: [], executable: [], timer: [], suspended: [] }
  // Another job is always around: only the retried job id may decide the answer.
  jobs.deadLetter = [{ id: 'job-other' }]
  if (lane !== undefined) jobs[lane] = [...(jobs[lane] ?? []), { id: 'job-1' }]
  return jobs
}

describe('retryFollowUp (#850)', () => {
  it('says failed again, with the failure time, when the job is dead-lettered after the retry', () => {
    expect(
      retryFollowUp(RETRY, lanes('deadLetter'), { failureTime: '2026-12-25T10:45:48.000Z' }),
    ).toEqual({ kind: 'failed-again', failureTime: '2026-12-25T10:45:48.000Z' })
  })

  it('pins the boundary: a failure one millisecond after the retry counts', () => {
    expect(
      retryFollowUp(RETRY, lanes('deadLetter'), { failureTime: '2026-12-25T10:45:37.001Z' }),
    ).toEqual({ kind: 'failed-again', failureTime: '2026-12-25T10:45:37.001Z' })
  })

  it('treats a failure at the same instant as the old failure: not known yet', () => {
    expect(retryFollowUp(RETRY, lanes('deadLetter'), { failureTime: SENT_AT })).toBeNull()
  })

  it('treats a failure before the retry as the old failure: not known yet', () => {
    expect(
      retryFollowUp(RETRY, lanes('deadLetter'), { failureTime: '2026-12-25T10:45:36.999Z' }),
    ).toBeNull()
  })

  it('does not guess when the dead-lettered job has no failure time', () => {
    expect(retryFollowUp(RETRY, lanes('deadLetter'), {})).toBeNull()
    expect(retryFollowUp(RETRY, lanes('deadLetter'), undefined)).toBeNull()
  })

  it.each(['executable', 'timer', 'suspended'] as const)(
    'is not known yet while the job waits in the %s lane',
    (lane) => {
      expect(
        retryFollowUp(RETRY, lanes(lane), { failureTime: '2026-12-25T10:45:48.000Z' }),
      ).toBeNull()
    },
  )

  it('says step completed when the job is in no lane any more', () => {
    expect(retryFollowUp(RETRY, lanes(undefined), undefined)).toEqual({ kind: 'completed' })
  })

  it('is not known yet before the lanes were read, or without a job id', () => {
    expect(retryFollowUp(RETRY, undefined, undefined)).toBeNull()
    expect(
      retryFollowUp({ sentAt: SENT_AT, jobId: undefined }, lanes(undefined), undefined),
    ).toBeNull()
  })
})
