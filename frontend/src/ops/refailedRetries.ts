// P-13b (#853): which audited retries sit in dead-letter again. Stub — the RED commit only
// fixes the signatures.
import type { AuditEntryDto } from '../api/model'

/** At most this many instance jobs reads per audit page load. */
export const REFAILED_CHECK_CAP = 20

export interface RetryTarget {
  engineId: string
  instanceId: string
}

export interface RetryCheck {
  /** Audit ids of retry rows whose instance has a dead-letter job now. */
  refailed: Set<string>
  /** Successful retry rows nobody could check (cap, engine down, still loading). */
  unchecked: number
}

export function retryKey(_engineId: string, _instanceId: string): string {
  throw new Error('not implemented')
}

export function retryTargets(_entries: AuditEntryDto[]): RetryTarget[] {
  throw new Error('not implemented')
}

export function classifyRetries(
  _entries: AuditEntryDto[],
  _hasDeadLetter: ReadonlyMap<string, boolean>,
): RetryCheck {
  throw new Error('not implemented')
}
