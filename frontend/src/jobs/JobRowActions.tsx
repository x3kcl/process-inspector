// Per-row job verbs of the Jobs page (#922): Retry job on the dead-letter lane, Fire timer
// now on the timer lane. Both go through the existing instance action door
// (useInstanceAction -> POST /api/instances/{engineId}/{instanceId}/actions/{verb}), so the
// BFF's guard ladder and audit apply unchanged; there is no jobs-level write path. Tier-0
// verbs: no reason field, a two-step confirm on prod, as on the instance page
// (inspect/tabs/ErrorsJobsTab.tsx). One component per row, so the per-instance hook is legal.
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { actionGate, needsTwoStepConfirm, VERBS, type Gate } from '../actions/catalog'
import { InlineConfirm } from '../actions/InlineConfirm'
import { problemBanner } from '../actions/problem'
import { useInstanceAction } from '../api/actions'
import { roleOn, useMe } from '../api/me'
import type { components } from '../api/schema'
import { useEngines } from '../api/useEngines'
import { ActionHint } from '../components/ActionHint'
import { useToast } from '../components/toast'

export interface JobRowActionsProps {
  row: components['schemas']['JobRow']
  /** The lane the page shows, as in its URL: executable, timer, suspended, deadletter, history. */
  lane: string
}

const VERB_OF_LANE: Partial<Record<string, typeof VERBS.retryJob | typeof VERBS.triggerTimer>> = {
  deadletter: VERBS.retryJob,
  timer: VERBS.triggerTimer,
}

const NO_INSTANCE: Gate = {
  enabled: false,
  reason: 'Blocked: no process instance',
  detail: 'this job belongs to no process instance (a case job); the verb acts per instance',
}

export function JobRowActions({ row, lane }: JobRowActionsProps) {
  const engineId = row.engineId ?? ''
  const instanceId = row.processInstanceId ?? ''
  const jobId = row.jobId ?? ''
  const queryClient = useQueryClient()
  const toast = useToast()
  const engines = useEngines()
  const me = useMe()
  const action = useInstanceAction(engineId, instanceId)
  const [refusal, setRefusal] = useState<string>()
  const meta = VERB_OF_LANE[lane]
  if (meta === undefined) return null

  const engine = (engines.data ?? []).find((candidate) => candidate.id === engineId)
  const gate =
    instanceId === ''
      ? NO_INSTANCE
      : actionGate({ meta, roleHint: roleOn(me.data, engineId), engineMode: engine?.mode })

  // Greyed, never hidden. Not InlineConfirm: its hint id is per verb, and a list has one
  // greyed control per row.
  if (!gate.enabled) {
    const hintId = `job-action-hint-${engineId}-${jobId}`
    return (
      <span className="action-slot">
        <button
          type="button"
          className="copy-btn action-btn"
          disabled
          title={gate.detail ?? gate.reason}
          aria-describedby={hintId}
        >
          {meta.label}
        </button>
        <ActionHint id={hintId} text={gate.reason ?? ''} tone="gate" />
      </span>
    )
  }

  const run = () => {
    setRefusal(undefined)
    action.mutate(
      { verb: meta.verb, body: { jobId } },
      {
        onSuccess: (result) => {
          toast({
            kind: 'success',
            text: result.deltaStatement ?? `${meta.verb} on job ${jobId} completed`,
            auditPath: `/inspect/${engineId}/${encodeURIComponent(instanceId)}?tab=audit`,
          })
        },
        onError: (error) => {
          setRefusal(problemBanner(error.problem))
        },
        // Whatever happened, the list is re-read: never an optimistic row.
        onSettled: () => {
          void queryClient.invalidateQueries({ queryKey: ['jobs'] })
        },
      },
    )
  }

  return (
    <>
      <InlineConfirm
        meta={meta}
        gate={gate}
        confirmText={`${meta === VERBS.retryJob ? 'Retry job' : 'Fire timer for job'} ${jobId} on ${engineId}?`}
        twoStep={needsTwoStepConfirm(meta, engine?.environment)}
        // Until the engine is known, neither its mode nor its environment is: wait.
        pending={action.isPending || engines.data === undefined}
        onConfirm={run}
      />
      {refusal !== undefined && (
        <div className="error-banner" role="alert">
          {refusal}
        </div>
      )}
    </>
  )
}
