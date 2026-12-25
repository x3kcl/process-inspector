// The one outcome line for the inline (no-modal) instance verbs (#848, #849). The outcome —
// failure or success — is kept per instance in the query cache, written by useInstanceAction
// at hook level, so it survives the unmount of the row that fired the verb (a retried job
// leaves the dead-letter lane before the request settles). Modal verbs keep their own banner and are never
// recorded here.
import { useQuery } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { problemBanner } from './problem'
import type { ActionProblem } from './problem'

export interface FailureOutcome {
  kind: 'failure'
  verb: string
  problem: ActionProblem
}

export interface SuccessOutcome {
  kind: 'success'
  verb: string
  /** The server's delta statement. */
  text: string
  auditPath: string
  /** ISO time the request was sent. */
  sentAt: string
  jobId?: string
}

export type ActionOutcome = FailureOutcome | SuccessOutcome

/** Where an outcome is shown: next to the header verbs, or above the job lanes. */
export type OutcomeScope = 'instance' | 'job'

const SCOPE_BY_VERB: Partial<Record<string, OutcomeScope>> = {
  suspend: 'instance',
  activate: 'instance',
  'retry-job': 'job',
  'trigger-timer': 'job',
  'reschedule-timer': 'job',
  'move-to-history-job': 'job',
}

/** The scope of an inline verb; undefined for every verb that reports elsewhere (modals). */
export function outcomeScope(verb: string): OutcomeScope | undefined {
  return SCOPE_BY_VERB[verb]
}

export function actionOutcomeKey(engineId: string, instanceId: string): string[] {
  return ['action-outcome', engineId, instanceId]
}

export function recordActionOutcome(
  queryClient: QueryClient,
  engineId: string,
  instanceId: string,
  outcome: ActionOutcome,
): void {
  if (outcomeScope(outcome.verb) === undefined) return
  queryClient.setQueryData(actionOutcomeKey(engineId, instanceId), outcome)
}

export function ActionOutcomeLine({
  outcome,
  followUp,
}: {
  outcome: ActionOutcome
  /** What a later read says happened next (#850) — shown after a success only. */
  followUp?: ReactNode
}) {
  if (outcome.kind === 'success') {
    // role=status, not a toast (#849): it stays until the next action replaces it.
    return (
      <div className="action-outcome action-outcome-success" role="status">
        <span aria-hidden>✓ </span>
        <span>{outcome.text}</span> <Link to={outcome.auditPath}>view audit</Link>
        {followUp !== undefined && <span className="action-outcome-followup">{followUp}</span>}
      </div>
    )
  }
  return (
    <div className="action-outcome action-outcome-failure" role="alert">
      <span aria-hidden>✗ </span>
      {problemBanner(outcome.problem)}
    </div>
  )
}

/** The stored outcome of this instance: a cache slot only recordActionOutcome writes. */
export function useActionOutcome(engineId: string, instanceId: string): ActionOutcome | undefined {
  const { data } = useQuery<ActionOutcome | null>({
    queryKey: actionOutcomeKey(engineId, instanceId),
    queryFn: () => null,
    enabled: false,
    staleTime: Infinity,
  })
  return data ?? undefined
}

/** The stored outcome of this instance, when its verb belongs to this place on the page. */
export function InstanceActionOutcome({
  engineId,
  instanceId,
  scope,
}: {
  engineId: string
  instanceId: string
  scope: OutcomeScope
}) {
  const outcome = useActionOutcome(engineId, instanceId)
  if (outcome === undefined || outcomeScope(outcome.verb) !== scope) return null
  return <ActionOutcomeLine outcome={outcome} />
}
