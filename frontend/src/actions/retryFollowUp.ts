// Stub for the RED commit of #850: always a wrong answer, so every case fails on its assertion.
import type { InstanceJobs } from '../api/model'

export type RetryFollowUp = { kind: 'failed-again'; failureTime: string } | { kind: 'completed' }

export const retryFollowUp: (
  retry: { sentAt: string; jobId: string | undefined },
  jobs: InstanceJobs | undefined,
  whyStuck: { failureTime?: string } | undefined,
) => RetryFollowUp | null = () => ({ kind: 'failed-again', failureTime: 'stub' })
