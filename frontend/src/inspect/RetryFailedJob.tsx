import { InlineConfirm } from '../actions/InlineConfirm'
import { VERBS, actionGate, needsTwoStepConfirm } from '../actions/catalog'
import { useInstanceAction } from '../api/actions'
import { roleOn, useMe } from '../api/me'
import { useEngines } from '../api/useEngines'
import { useInstanceJobs } from './useInstanceQueries'

/** The tab's "Retry job" verb under the name the banner gives it; everything else is shared. */
const RETRY_FROM_BANNER = { ...VERBS.retryJob, label: 'Retry failed job' }

/**
 * The retry in the "why stuck" banner (SPEC §4, #873): the Errors & Jobs tab's tier-0 retry,
 * one click away for a mouse user. It reads the job from the tab's own jobs query (vitals
 * carry no job id) and reuses the tab's gate and inline confirm, so role, read-only engine
 * and the prod two-step behave the same. Confirming opens the tab, where the outcome line
 * and its follow-up render — none of that is repeated here. With several dead-letter jobs
 * the button only opens the lane: which one to retry stays the operator's call.
 */
export function RetryFailedJob({
  engineId,
  instanceId,
  onOpenJobs,
}: {
  engineId: string
  instanceId: string
  onOpenJobs: () => void
}) {
  const jobs = useInstanceJobs(engineId, instanceId)
  const engines = useEngines()
  const me = useMe()
  const action = useInstanceAction(engineId, instanceId)

  const deadLetter = jobs.data?.deadLetter ?? []
  const job = deadLetter.at(0)
  if (job === undefined) return null // lanes not loaded, or the job already left the lane
  if (deadLetter.length > 1) {
    return (
      <button type="button" className="compare-cta" onClick={onOpenJobs}>
        Retry failed jobs ({deadLetter.length})…
      </button>
    )
  }
  const engine = (engines.data ?? []).find((candidate) => candidate.id === engineId)
  return (
    <InlineConfirm
      meta={RETRY_FROM_BANNER}
      gate={actionGate({
        meta: VERBS.retryJob,
        roleHint: roleOn(me.data, engineId),
        engineMode: engine?.mode,
      })}
      confirmText={`Retry job ${job.id ?? '?'}?`}
      twoStep={needsTwoStepConfirm(VERBS.retryJob, engine?.environment)}
      pending={action.isPending}
      onConfirm={() => {
        action.mutate({ verb: VERBS.retryJob.verb, body: { jobId: job.id } })
        onOpenJobs()
      }}
    />
  )
}
