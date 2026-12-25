// P-16 (#854): the error-card link opens FAILED + RETRYING, but a filter-scope retry is only
// offered when every chip is FAILED (intersection.ts — only dead-lettered members have a job
// to retry). This names the narrowing that unblocks it; the rule itself stays untouched.
import type { InstanceStatus } from '../api/model'

/** The status chips to narrow to so retry is offered, or null when narrowing cannot help. */
export function retryNarrowing(statuses: readonly string[] | undefined): InstanceStatus[] | null {
  const chips = statuses ?? []
  return chips.includes('FAILED') && chips.length > 1 ? ['FAILED'] : null
}
