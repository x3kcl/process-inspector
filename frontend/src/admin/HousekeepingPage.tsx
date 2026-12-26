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
import { DataTable } from '../components/DataTable'
import { JobOutcomeLine } from '../bulk/JobOutcomeLine'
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
  const [keyMatch, setKeyMatch] = useState<'exact' | 'prefix'>('exact')
  const [finishedBefore, setFinishedBefore] = useState('')
  // The preview is stored with the filter it answered: it counts only while that filter is
  // still the one on screen (this also drops an answer that arrives after a later edit).
  const [previewed, setPreviewed] = useState<{ key: string; page: Preview } | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [jobId, setJobId] = useState<string>()

  const filter: Body = {
    scope,
    definitionKey: definitionKey.trim() || undefined,
    definitionVersion: version.trim() === '' ? undefined : Number(version),
    businessKey: businessKey.trim() || undefined,
    businessKeyPrefix: businessKey.trim() !== '' && keyMatch === 'prefix' ? true : undefined,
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
      : preview.capped === true
        ? 'Too many matches for one run — narrow the definition or the end date.'
        : count === 0
          ? 'Nothing matches — nothing to delete.'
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
            aria-describedby="key-match-help"
            onChange={(event) => {
              setBusinessKey(event.target.value)
            }}
          />
        </label>
        <label>
          Key match
          <select
            value={keyMatch}
            onChange={(event) => {
              setKeyMatch(event.target.value === 'prefix' ? 'prefix' : 'exact')
            }}
          >
            <option value="exact">is exactly</option>
            <option value="prefix">starts with</option>
          </select>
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
      <p id="key-match-help" className="strip-note">
        The business key is compared in full, upper and lower case included. &quot;Starts with&quot;
        takes every key that begins with the text. There are no wildcards: * and % count as normal
        characters.
      </p>
      {jobId !== undefined && (
        <JobOutcomeLine
          jobId={jobId}
          onDismiss={() => {
            setJobId(undefined)
          }}
        />
      )}
      {preview !== null && <PreviewScope preview={preview} />}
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
          onQueued={(id) => {
            setConfirming(false)
            setJobId(id)
            setPreviewed(null) // the preview is spent: the next delete needs a new one
          }}
        />
      )}
    </div>
  )
}

/** Says PRODUCTION only when a production case matches; the guards follow `prodInScope` instead. */
function prodMatchedIn(preview: Preview): boolean {
  return preview.prodMatched ?? preview.prodInScope === true
}

/** A capped preview stopped counting: its counts are lower bounds, and a zero proves nothing. */
function CappedNote({ preview }: { preview: Preview }) {
  if (preview.capped !== true) return null
  return (
    <p className="strip-note">
      Counting stopped at the limit, so an engine can have more matches than shown.
      {preview.prodInScope === true &&
        !prodMatchedIn(preview) &&
        ' Production can have matches too.'}
    </p>
  )
}

/** The preview answer: matches per engine, and the first of them by name (#993). */
function PreviewScope({ preview }: { preview: Preview }) {
  const count = preview.count ?? 0
  const atLeast = preview.capped === true
  const engines = preview.perEngine ?? []
  const sample = preview.sample ?? []
  const engineName = (id: string | undefined) =>
    engines.find((engine) => engine.engineId === id)?.engineName ?? id
  const sampleTitle = `First ${String(sample.length)} of ${atLeast ? 'at least ' : ''}${String(count)} match${count === 1 ? '' : 'es'}`
  return (
    <>
      <p>
        {atLeast ? 'At least ' : ''}
        {count} match{count === 1 ? '' : 'es'}
        {prodMatchedIn(preview) ? ', including PRODUCTION' : ''}.
      </p>
      {engines.length > 0 && (
        <ul aria-label="Matches per engine">
          {engines.map((engine) => (
            <li key={engine.engineId}>
              {engine.engineName} ({engine.environment}): {atLeast ? 'at least ' : ''}
              {engine.count ?? 0}
            </li>
          ))}
        </ul>
      )}
      <CappedNote preview={preview} />
      {sample.length > 0 && (
        <>
          <p>{sampleTitle}:</p>
          <DataTable
            caption={sampleTitle}
            columns={[
              { id: 'key', header: 'Business key', cell: (hit) => hit.businessKey ?? '(none)' },
              { id: 'id', header: 'Instance', cell: (hit) => <code>{hit.instanceId}</code> },
              { id: 'engine', header: 'Engine', cell: (hit) => engineName(hit.engineId) },
            ]}
            rows={sample}
            rowKey={(hit) => `${hit.engineId ?? ''}:${hit.instanceId ?? ''}`}
            empty="No matches."
          />
        </>
      )}
    </>
  )
}

/** "A", "A and B", "A, B and C". */
function nameList(names: string[]): string {
  return names.length < 2
    ? names.join('')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

interface ConfirmProps {
  filter: Body
  preview: Preview
  /** Re-run the preview for the same filter (after a count drift). */
  onRefresh: () => void
  onClose: () => void
  onQueued: (jobId: string | undefined) => void
}

function ConfirmDelete({ filter, preview, onRefresh, onClose, onQueued }: ConfirmProps) {
  const toast = useToast()
  const prod = preview.prodInScope === true
  const environment = prod ? 'prod' : undefined
  const prodMatched = prodMatchedIn(preview)
  const engines = preview.perEngine ?? []
  // Reached by a refresh after a count drift: the counts per engine prove nothing then.
  const capped = preview.capped === true
  const losing = capped ? [] : engines.filter((engine) => (engine.count ?? 0) > 0)
  const idleProd = engines.filter(
    (engine) => engine.environment === 'prod' && (engine.count ?? 0) === 0,
  )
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
      onQueued(job.id)
    },
  })
  const problem = submitM.error instanceof ActionError ? submitM.error.problem : undefined
  const driftProblem = problem?.code === 'bulk-count-drift' ? problem : undefined
  const dispatchedMaybe = problem?.outcome === 'unknown'

  // A refresh after a count drift can come back empty or over the cap: nothing to confirm then.
  const hint =
    count === 0 || capped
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
      // The band names what loses data; the guard below stays strict for every production scope.
      environment={prodMatched ? 'prod' : undefined}
      onClose={onClose}
      footer={footer}
    >
      <p className="modal-verb-badges">
        <span className="reversibility rev-irreversible">IRREVERSIBLE</span> the history of{' '}
        {capped ? 'at least ' : ''}
        <strong>{count}</strong> finished instance{count === 1 ? '' : 's'} is deleted
        {losing.length > 0 &&
          ` on ${nameList(losing.map((e) => `${e.engineName ?? e.engineId ?? '?'} (${String(e.count)})`))}`}
        {prodMatched && ' — including PRODUCTION'}. The count is resolved again at submit.
      </p>
      <CappedNote preview={preview} />
      {prod && !capped && !prodMatched && idleProd.length > 0 && (
        <p className="strip-note">
          {nameList(idleProd.map((e) => e.engineName ?? e.engineId ?? '?'))}{' '}
          {idleProd.length === 1 ? 'is in scope and has' : 'are in scope and have'} no match now.
          The scope is resolved again at submit, so the count is asked for.
        </p>
      )}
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
            {prodMatched ? ' deleting on production' : ' the delete'}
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
