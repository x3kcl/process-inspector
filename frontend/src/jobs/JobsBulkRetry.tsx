// Bulk retry of ticked dead-letter jobs (#981). One submit through the existing bulk door
// (POST /api/bulk, verb retry-job, one item per job id): audit, role tier, guards, the per-item
// report and "no auto-retry" are the bulk job's, nothing is new here. Mounted only while jobs
// are ticked. Same frame as the search page's bulk bar (bulk/BulkBar.tsx).
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { actionGate, VERBS, type Gate } from '../actions/catalog'
import { isReauthChallenge, problemBanner } from '../actions/problem'
import { ReauthNotice, useReauthStale } from '../actions/ReauthNotice'
import { useSubmitBulk } from '../api/bulk'
import { roleOn, useMe } from '../api/me'
import type { components } from '../api/schema'
import { useEngines } from '../api/useEngines'
import {
  BULK_CAP,
  perEngineSplit,
  reversibilityNote,
  targetEnvironment,
} from '../bulk/intersection'
import { ActionHint } from '../components/ActionHint'
import { ModalShell } from '../components/ModalShell'
import { TicketField, ticketValue } from '../components/TicketField'
import { useToast } from '../components/toast'
import { useOpsDrawer } from '../ops/drawerState'

type Row = components['schemas']['JobRow']

interface Props {
  /** The ticked jobs that are in the list now. Never empty. */
  jobs: Row[]
  onClear: () => void
}

export function JobsBulkRetry({ jobs, onClear }: Props) {
  const engines = useEngines()
  const me = useMe()
  const [open, setOpen] = useState(false)
  const engineIds = [...new Set(jobs.map((job) => job.engineId ?? ''))]
  // The first engine that refuses speaks for the selection, as on the search page.
  const blocked = engineIds
    .map((id) =>
      actionGate({
        meta: VERBS.retryJob,
        roleHint: roleOn(me.data, id),
        engineMode: engines.data?.find((engine) => engine.id === id)?.mode,
      }),
    )
    .find((gate) => !gate.enabled)
  const gate: Gate =
    jobs.length > BULK_CAP
      ? { enabled: false, reason: `Too many: at most ${String(BULK_CAP)} jobs per bulk retry` }
      : (blocked ?? { enabled: true })
  return (
    <div className="bulk-bar" role="toolbar" aria-label="bulk actions">
      <span className="bulk-count">{jobs.length} selected</span>
      <span className="action-slot">
        <button
          type="button"
          className="copy-btn action-btn"
          // Until the engines are known, neither their mode nor their environment is: wait.
          disabled={!gate.enabled || engines.data === undefined}
          title={gate.enabled ? VERBS.retryJob.plain : (gate.detail ?? gate.reason)}
          aria-describedby={gate.enabled ? undefined : 'jobs-bulk-hint'}
          onClick={() => {
            setOpen(true)
          }}
        >
          Retry selected jobs
        </button>
        {!gate.enabled && <ActionHint id="jobs-bulk-hint" text={gate.reason ?? ''} tone="gate" />}
      </span>
      <button type="button" className="copy-btn" onClick={onClear}>
        Clear selection
      </button>
      {open && (
        <RetryModal
          jobs={jobs}
          onClose={() => {
            setOpen(false)
          }}
          onSubmitted={onClear}
        />
      )}
    </div>
  )
}

function RetryModal({
  jobs,
  onClose,
  onSubmitted,
}: {
  jobs: Row[]
  onClose: () => void
  onSubmitted: () => void
}) {
  const engines = useEngines()
  const queryClient = useQueryClient()
  const toast = useToast()
  const drawer = useOpsDrawer()
  const submit = useSubmitBulk()
  const [reason, setReason] = useState('')
  const [ticket, setTicket] = useState('')
  const reasonOk = reason.trim().length >= 10
  const reauthNeeded =
    useReauthStale() || (submit.error !== null && isReauthChallenge(submit.error.problem))
  const split = perEngineSplit(jobs)
  const count = `${String(jobs.length)} job${jobs.length === 1 ? '' : 's'}`

  const dispatch = () => {
    submit.mutate(
      {
        verb: VERBS.retryJob.verb,
        reason: reason.trim(),
        ticketId: ticketValue(ticket),
        items: jobs.map((job) => ({
          engineId: job.engineId ?? '',
          instanceId: job.processInstanceId ?? '',
          jobId: job.jobId ?? '',
        })),
      },
      {
        onSuccess: (job) => {
          toast({
            kind: 'success',
            text: `Bulk retry submitted — ${count}, tracked as job ${(job.id ?? '').slice(0, 8)}…. Progress in the operations drawer.`,
          })
          if (job.id !== undefined) drawer.focusJob(job.id)
          void queryClient.invalidateQueries({ queryKey: ['jobs'] })
          onSubmitted()
        },
      },
    )
  }

  return (
    <ModalShell
      title={`Retry jobs — ${VERBS.retryJob.plain}`}
      environment={targetEnvironment(jobs, engines.data ?? [])}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <div className="action-slot">
            <button
              type="button"
              className="primary"
              disabled={!reasonOk || submit.isPending || reauthNeeded}
              aria-describedby={reasonOk ? undefined : 'jobs-bulk-submit-hint'}
              onClick={dispatch}
            >
              {submit.isPending ? 'Submitting…' : `Retry ${count}`}
            </button>
            {!reasonOk && (
              <ActionHint
                id="jobs-bulk-submit-hint"
                text="Reason too short — 10+ characters"
                tone="gate"
              />
            )}
          </div>
        </>
      }
    >
      <p className="bulk-scope">
        {count} across {split.length} engine{split.length === 1 ? '' : 's'}:{' '}
        {split.map(([engineId, jobCount]) => `${engineId} (${String(jobCount)})`).join(' · ')}
      </p>
      <details>
        <summary>show the jobs</summary>
        <ul className="cascade-list">
          {jobs.map((job) => (
            <li key={`${job.engineId ?? ''}:${job.jobId ?? ''}`}>
              <code>{job.jobId}</code> of {job.engineId}:{job.processInstanceId}
            </li>
          ))}
        </ul>
      </details>
      <p className="strip-note">
        Executed per job — no cross-engine transaction. Each job runs the full guard chain and
        writes its own audit row; partial failure is reported per job in the operations drawer,
        never rolled back.
      </p>
      <p className="strip-note">{reversibilityNote('retry-job')}</p>
      <label className="modal-field">
        Why are you doing this? (required, 10+ characters — saved to the audit trail on every job)
        <textarea
          value={reason}
          rows={2}
          maxLength={2000}
          aria-invalid={!reasonOk}
          onChange={(event) => {
            setReason(event.target.value)
          }}
        />
      </label>
      <TicketField value={ticket} onChange={setTicket} />
      {reauthNeeded ? (
        <ReauthNotice />
      ) : (
        submit.error !== null && (
          <div className="error-banner" role="alert">
            {problemBanner(submit.error.problem)}
          </div>
        )
      )}
    </ModalShell>
  )
}
