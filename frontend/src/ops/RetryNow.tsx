// #1000: an audit row says "re-queued" for good, but the step can fail again seconds later. These
// two parts put the engine's current answer next to the outcome; the row itself stays as audited.
import { use } from 'react'
import type { AuditEntryDto } from '../api/model'
import { Ts } from '../lib/Ts'
import { REFAILED_CHECK_CAP, RetryCheckContext } from './refailedRetries'
import type { RetryState } from './refailedRetries'

const VIEW: Record<RetryState, { label: string; className: string; title: string }> = {
  'failed-again': {
    label: 'failed again',
    className: 'outcome-failed',
    title: 'The instance has a dead-letter job now.',
  },
  'no-dead-letter': {
    label: 'no dead-letter job now',
    className: 'outcome-skipped',
    title: 'The step has run, or it is still being tried.',
  },
  checking: { label: 'checking…', className: 'outcome-skipped', title: 'Asking the engine.' },
  unavailable: {
    label: 'could not check',
    className: 'outcome-unknown',
    title: 'The jobs of the instance could not be read. Open the instance to verify.',
  },
  'over-cap': {
    label: 'not checked',
    className: 'outcome-unknown',
    title: `Only ${String(REFAILED_CHECK_CAP)} instances are checked per page. Open the instance to verify.`,
  },
}

/** Beside the outcome of one audit row; nothing for a row that is not an accepted retry. */
export function RetryNow({ entry }: { entry: AuditEntryDto }) {
  const state = use(RetryCheckContext)?.stateOf(entry) ?? null
  if (state === null) return null
  const view = VIEW[state]
  return (
    <>
      {' · '}
      <span className={view.className} title={view.title}>
        {view.label}
      </span>
    </>
  )
}

/** Above the rows: what the words mean, how old the answer is, and the check on demand. */
export function RetryNowNote() {
  const check = use(RetryCheckContext)
  if (check === null || check.checked === 0) return null
  return (
    <div className="action-hint action-hint-info">
      Next to “re-queued”: whether the instance has a dead-letter job now. For at most{' '}
      {REFAILED_CHECK_CAP} instances; the audit row does not change.{' '}
      {check.asOf !== null && (
        <>
          Checked <Ts iso={new Date(check.asOf).toISOString()} relative />.{' '}
        </>
      )}
      <button
        type="button"
        className="copy-btn"
        disabled={check.fetching}
        onClick={check.checkAgain}
      >
        Check again
      </button>
    </div>
  )
}
