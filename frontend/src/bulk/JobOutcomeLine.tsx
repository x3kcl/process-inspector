// #994: the result of a bulk job, shown on the page or card where it was started. It reads the
// same persisted job as the operations drawer (same query key, same polling), never a guess.
import { Link } from 'react-router'
import { jobActive, useBulkJob } from '../api/bulk'
import type { BulkJobDto } from '../api/bulk'
import { useLive } from '../live/live'
import { useOpsDrawer } from '../ops/drawerState'
import { outcomeLabel } from '../ops/outcome'

interface Props {
  jobId: string
  /** Where the current state of the retried cases shows; only used for a retry. */
  stateHref?: string
  onDismiss: () => void
}

const ENDED: Record<string, string> = { CANCELLED: 'Stopped', INTERRUPTED: 'Interrupted' }

function summary(job: BulkJobDto): string {
  const tally = (key: string) => job.tallies?.[key] ?? 0
  if (jobActive(job)) {
    const total = job.totalItems ?? 0
    const settled = total - tally('pending') - tally('dispatched')
    return `Running: ${String(settled)} of ${String(total)} done.`
  }
  const isDelete = job.verb === 'delete-history' || job.verb === 'delete-case-history'
  const parts: [number, string, boolean][] = [
    [tally('ok'), isDelete ? 'deleted' : outcomeLabel(job.verb, 'ok'), true],
    [tally('skipped'), 'skipped', false],
    [tally('skipped_protected'), 'skipped: protected', false],
    [tally('failed'), 'failed', true],
    [tally('unknown'), 'unknown', false],
    [tally('not_run'), 'not run', false],
  ]
  const text = parts
    .filter(([count, , always]) => always || count > 0)
    .map(([count, label]) => `${String(count)} ${label}`)
    .join(', ')
  return `${ENDED[job.state ?? ''] ?? 'Finished'}: ${text}.`
}

/** The rows of this job: one per case, all written after the submit. */
function logHref(job: BulkJobDto): string {
  const query = new URLSearchParams({ action: job.verb ?? '', since: job.submittedAt ?? '' })
  return `/audit?${query.toString()}`
}

export function JobOutcomeLine({ jobId, stateHref, onDismiss }: Props) {
  const drawer = useOpsDrawer()
  const query = useBulkJob(jobId, useLive())
  const job = query.data
  const bad =
    query.isError ||
    (job !== undefined &&
      !jobActive(job) &&
      (job.state !== 'COMPLETED' ||
        (job.tallies?.failed ?? 0) > 0 ||
        (job.tallies?.unknown ?? 0) > 0))

  return (
    <div
      className={`callout ${bad ? 'callout-amber' : 'callout-info'}`}
      data-testid="job-outcome-line"
    >
      <span role="status">
        {job !== undefined
          ? summary(job)
          : query.isError
            ? 'The job was accepted, but its state cannot be read now.'
            : 'The job was accepted.'}
        {job?.verb === 'retry-job' &&
          (job.tallies?.ok ?? 0) > 0 &&
          ' Re-queued is not yet repaired: the step runs again and can fail again.'}
      </span>{' '}
      {job?.verb === 'retry-job' && stateHref !== undefined && (
        <>
          <Link to={stateHref}>See the current state</Link>{' '}
        </>
      )}
      {job !== undefined && (
        <>
          <Link to={logHref(job)}>Ops log</Link>{' '}
        </>
      )}
      <button
        type="button"
        className="copy-btn"
        onClick={() => {
          drawer.focusJob(jobId)
        }}
      >
        Show each case
      </button>{' '}
      <button type="button" className="copy-btn" onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  )
}
