// `/admin/housekeeping` (SPEC §7 "Delete completed history", ADMIN). P-10 (#858): the page holds
// the filter and its preview; the delete itself is confirmed in the shared guarded modal. The
// typed count is an attestation, so code never writes it, and the delete is offered only for a
// preview of exactly the filter on screen — editing any filter field makes the preview stale.
import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { api, ApiError } from '../api/client'
import type { components } from '../api/schema'
import { ActionError } from '../api/actions'
import { useMe } from '../api/me'
import { reasonRule } from '../actions/catalog'
import { useProdGuard } from '../actions/guard'
import { parseActionProblem, problemBanner } from '../actions/problem'
import { GuardFields } from '../components/GuardFields'
import { ModalShell } from '../components/ModalShell'
import { RoleHint } from '../components/RoleHint'
import { TicketField, ticketValue } from '../components/TicketField'
import { useToast } from '../components/toast'

type Preview = components['schemas']['HistoryPreview']
type Body = components['schemas']['HistoryDeleteRequest']

async function fetchPreview(filter: Body): Promise<Preview> {
  const { data, error, response } = await api.POST('/api/bulk/history/preview', { body: filter })
  if (data === undefined) throw new ApiError(response.status, error)
  return data
}

/**
 * ADMIN only on the BFF. P-18 (#859): a known lower role gets the reason instead of a form that
 * can only answer 403; while the identity is not loaded the form stays (never gate on a guess).
 */
export function HousekeepingPage() {
  const me = useMe()
  if (me.data !== undefined && me.data.role !== 'ADMIN') {
    return (
      <div className="page">
        <h2>Delete completed history</h2>
        <RoleHint floor="ADMIN" role={me.data.role} />
      </div>
    )
  }
  return <HousekeepingForm />
}

/** ADMIN wizard: delete finished history older than a bound. */
function HousekeepingForm() {
  const [scope, setScope] = useState<'bpmn' | 'cmmn'>('bpmn')
  const [definitionKey, setDefinitionKey] = useState('')
  const [version, setVersion] = useState('')
  const [businessKey, setBusinessKey] = useState('')
  const [finishedBefore, setFinishedBefore] = useState('')
  // The preview is stored with the filter it answered: it counts only while that filter is
  // still the one on screen (this also drops an answer that arrives after a later edit).
  const [previewed, setPreviewed] = useState<{ key: string; page: Preview } | null>(null)
  const [confirming, setConfirming] = useState(false)

  const filter: Body = {
    scope,
    definitionKey: definitionKey.trim() || undefined,
    definitionVersion: version.trim() === '' ? undefined : Number(version),
    businessKey: businessKey.trim() || undefined,
    finishedBefore: finishedBefore === '' ? undefined : new Date(finishedBefore).toISOString(),
  }
  const filterKey = JSON.stringify(filter)

  const previewM = useMutation({
    mutationFn: fetchPreview,
    onSuccess: (page, asked) => {
      setPreviewed({ key: JSON.stringify(asked), page })
    },
  })
  const runPreview = () => {
    previewM.mutate(filter)
  }

  const preview = previewed?.key === filterKey ? previewed.page : null
  const count = preview?.count ?? 0
  const blocked =
    preview === null
      ? 'Preview the filter first.'
      : count === 0
        ? 'Nothing matches — nothing to delete.'
        : preview.capped === true
          ? 'Too many matches for one run — narrow the definition or the end date.'
          : undefined

  return (
    <div className="page">
      <h2>Delete completed history</h2>
      <p>
        Finished instances only. An ended-before bound is required. On a production engine, name the
        definition and type the count. This cannot be undone.
      </p>
      {/* Enter never submits this dangerous form — every step is an explicit button. */}
      <form
        className="grant-form"
        onSubmit={(event) => {
          event.preventDefault()
        }}
      >
        <label>
          Scope
          <select
            value={scope}
            onChange={(event) => {
              setScope(event.target.value === 'cmmn' ? 'cmmn' : 'bpmn')
            }}
          >
            <option value="bpmn">process</option>
            <option value="cmmn">case</option>
          </select>
        </label>
        <label>
          Definition key
          <input
            value={definitionKey}
            onChange={(event) => {
              setDefinitionKey(event.target.value)
            }}
          />
        </label>
        <label>
          Version
          <input
            value={version}
            onChange={(event) => {
              setVersion(event.target.value)
            }}
          />
        </label>
        <label>
          Business key
          <input
            value={businessKey}
            onChange={(event) => {
              setBusinessKey(event.target.value)
            }}
          />
        </label>
        <label>
          Ended before
          <input
            type="datetime-local"
            value={finishedBefore}
            onChange={(event) => {
              setFinishedBefore(event.target.value)
            }}
          />
        </label>
        <button type="button" disabled={previewM.isPending} onClick={runPreview}>
          Preview
        </button>
        <button
          type="button"
          className="danger"
          disabled={blocked !== undefined}
          title={blocked}
          onClick={() => {
            setConfirming(true)
          }}
        >
          Delete history…
        </button>
      </form>
      {preview !== null && (
        <p>
          {preview.capped === true ? 'At least ' : ''}
          {count} match{preview.prodInScope === true ? ' (includes production)' : ''}.
        </p>
      )}
      {blocked !== undefined && <p className="strip-note">{blocked}</p>}
      {previewM.isError && (
        <div className="error-banner" role="alert">
          {previewM.error.message}
        </div>
      )}
      {confirming && preview !== null && (
        <ConfirmDelete
          filter={filter}
          preview={preview}
          onRefresh={runPreview}
          onClose={() => {
            setConfirming(false)
          }}
          onQueued={() => {
            setConfirming(false)
            setPreviewed(null) // the preview is spent: the next delete needs a new one
          }}
        />
      )}
    </div>
  )
}

interface ConfirmProps {
  filter: Body
  preview: Preview
  /** Re-run the preview for the same filter (after a count drift). */
  onRefresh: () => void
  onClose: () => void
  onQueued: () => void
}

function ConfirmDelete({ filter, preview, onRefresh, onClose, onQueued }: ConfirmProps) {
  const toast = useToast()
  const prod = preview.prodInScope === true
  // The preview only says "production or not", so a non-production scope gets the neutral band.
  const environment = prod ? 'prod' : undefined
  const count = preview.count ?? 0
  const expectedToken = String(count)
  const guard = useProdGuard({
    reasonRule: reasonRule(3, environment),
    environment,
    expectedToken,
    needsToken: prod,
  })

  const submitM = useMutation({
    mutationFn: async () => {
      const { data, error, response } = await api.POST('/api/bulk/history', {
        body: {
          ...filter,
          reason: guard.reason.trim(),
          ticketId: ticketValue(guard.ticket),
          confirmedCount: prod ? Number(guard.typed) : undefined,
        },
      })
      if (data === undefined) throw new ActionError(parseActionProblem(response.status, error))
      return data
    },
    onSuccess: (job) => {
      toast({ kind: 'success', text: `Housekeeping ${job.id ?? ''} queued.` })
      onQueued()
    },
  })
  const problem = submitM.error instanceof ActionError ? submitM.error.problem : undefined
  const driftProblem = problem?.code === 'bulk-count-drift' ? problem : undefined
  const dispatchedMaybe = problem?.outcome === 'unknown'

  // A refresh after a count drift can come back empty or over the cap: nothing to confirm then.
  const hint =
    count === 0 || preview.capped === true
      ? 'Nothing to delete with this count — cancel and narrow the filter'
      : !guard.reasonOk
        ? 'Reason too short — 10+ characters'
        : !guard.tokenOk
          ? `Type ${expectedToken} to enable`
          : dispatchedMaybe
            ? 'Blocked: previous attempt outcome unknown — do not resubmit'
            : undefined

  const footer = (
    <>
      <button type="button" onClick={onClose}>
        Cancel
      </button>
      <button
        type="button"
        className="danger"
        disabled={hint !== undefined || submitM.isPending}
        title={hint}
        onClick={() => {
          submitM.mutate()
        }}
      >
        {submitM.isPending
          ? 'Queueing…'
          : `Delete ${expectedToken} finished instance${count === 1 ? '' : 's'}`}
      </button>
    </>
  )

  return (
    <ModalShell
      title="Delete completed history"
      environment={environment}
      onClose={onClose}
      footer={footer}
    >
      <p className="modal-verb-badges">
        <span className="reversibility rev-irreversible">IRREVERSIBLE</span> the history of{' '}
        <strong>{count}</strong> finished instance{count === 1 ? '' : 's'}
        {prod && ' — including PRODUCTION'} is deleted. The count is resolved again at submit.
      </p>
      {driftProblem !== undefined && (
        <div className="error-banner" role="alert">
          {problemBanner(driftProblem)}{' '}
          <button
            type="button"
            onClick={() => {
              guard.setTyped('')
              submitM.reset()
              onRefresh()
            }}
          >
            Refresh the count
          </button>
        </div>
      )}
      <GuardFields
        guard={guard}
        expectedToken={expectedToken}
        tokenFieldLabel={
          <>
            Type <code>{expectedToken}</code> — the number of matching instances — to confirm
            deleting on production
          </>
        }
      />
      <TicketField value={guard.ticket} onChange={guard.setTicket} />
      {driftProblem === undefined && submitM.isError && (
        <div className="error-banner" role="alert">
          {problem !== undefined ? problemBanner(problem) : submitM.error.message}
        </div>
      )}
    </ModalShell>
  )
}
