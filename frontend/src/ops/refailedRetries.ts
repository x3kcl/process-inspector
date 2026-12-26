// P-13b (#853): which audited retries sit in dead-letter again. An audit row records the
// dispatch only ("re-queued") and carries no later state, so the operations log asks the
// existing instance jobs endpoint — once per distinct engine+instance, capped — whether the
// instance has a dead-letter job NOW. That is a signal, not proof the same job failed again;
// the report wording says so. Audit rows are never rewritten.
// #1000: the same answer stands next to the outcome of the row (RetryNow.tsx).
import { createContext } from 'react'
import { useQueries } from '@tanstack/react-query'
import type { AuditEntryDto } from '../api/model'
import { fetchInstanceJobs } from '../api/queries'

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

/** What the engine says now about the instance of an accepted retry. */
export type RetryState = 'failed-again' | 'no-dead-letter' | 'checking' | 'unavailable' | 'over-cap'

export interface LiveRetryCheck extends RetryCheck {
  /** null for a row that is not an accepted single-instance retry. */
  stateOf: (entry: AuditEntryDto) => RetryState | null
  /** Instances read for this log; 0 = there is nothing to check. */
  checked: number
  /** Time of the oldest answer shown (epoch ms); null = no answer yet. */
  asOf: number | null
  fetching: boolean
  checkAgain: () => void
}

/** Context, not a column closure: an answer re-renders the cells without new grid columns. */
export const RetryCheckContext = createContext<LiveRetryCheck | null>(null)

export function retryKey(engineId: string, instanceId: string): string {
  return `${engineId}\n${instanceId}`
}

/** A single-instance retry the engine accepted — the only rows that read "re-queued". */
function retryTarget(entry: AuditEntryDto): RetryTarget | null {
  if (entry.action !== 'retry-job' || entry.outcome !== 'ok') return null
  if (typeof entry.engineId !== 'string' || entry.engineId === '') return null
  if (typeof entry.instanceId !== 'string' || entry.instanceId === '') return null
  return { engineId: entry.engineId, instanceId: entry.instanceId }
}

/** The distinct instances to read jobs for, in log order, capped at REFAILED_CHECK_CAP. */
export function retryTargets(entries: AuditEntryDto[]): RetryTarget[] {
  const distinct = new Map<string, RetryTarget>()
  for (const entry of entries) {
    const target = retryTarget(entry)
    if (target !== null) distinct.set(retryKey(target.engineId, target.instanceId), target)
  }
  return [...distinct.values()].slice(0, REFAILED_CHECK_CAP)
}

/** `hasDeadLetter` holds the answered reads only; a retry row without an answer is unchecked. */
export function classifyRetries(
  entries: AuditEntryDto[],
  hasDeadLetter: ReadonlyMap<string, boolean>,
): RetryCheck {
  const refailed = new Set<string>()
  let unchecked = 0
  for (const entry of entries) {
    const target = retryTarget(entry)
    if (target === null) continue
    const answer = hasDeadLetter.get(retryKey(target.engineId, target.instanceId))
    if (answer === undefined || entry.id === undefined) unchecked += 1
    else if (answer) refailed.add(entry.id)
  }
  return { refailed, unchecked }
}

/** The jobs reads behind {@link classifyRetries}; shares the instance page's cache key. */
export function useRefailedRetries(entries: AuditEntryDto[] | undefined): LiveRetryCheck {
  const targets = retryTargets(entries ?? [])
  const reads = useQueries({
    queries: targets.map((target) => ({
      queryKey: ['instance', target.engineId, target.instanceId, 'jobs'],
      queryFn: () => fetchInstanceJobs(target),
      staleTime: 15_000,
      retry: false,
    })),
  })
  const states = new Map<string, RetryState>()
  const hasDeadLetter = new Map<string, boolean>()
  const answeredAt: number[] = []
  reads.forEach((read, i) => {
    const key = retryKey(targets[i].engineId, targets[i].instanceId)
    // A failed re-read keeps the old data in the cache: that answer no longer counts.
    if (read.isError) states.set(key, 'unavailable')
    else if (read.data === undefined) states.set(key, 'checking')
    else {
      const dead = (read.data.deadLetter ?? []).length > 0
      states.set(key, dead ? 'failed-again' : 'no-dead-letter')
      hasDeadLetter.set(key, dead)
      answeredAt.push(read.dataUpdatedAt)
    }
  })
  return {
    ...classifyRetries(entries ?? [], hasDeadLetter),
    stateOf: (entry) => {
      const target = retryTarget(entry)
      if (target === null) return null
      return states.get(retryKey(target.engineId, target.instanceId)) ?? 'over-cap'
    },
    checked: targets.length,
    asOf: answeredAt.length > 0 ? Math.min(...answeredAt) : null,
    fetching: reads.some((read) => read.isFetching),
    checkAgain: () => {
      for (const read of reads) void read.refetch()
    },
  }
}
