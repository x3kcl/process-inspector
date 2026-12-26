// The global operations log (SPEC §9, M4 straggler): every corrective action across all
// engines and instances, Postgres-truth, filterable by actor / action / time window.
// Read-only — the per-instance Audit & Notes tab stays the handover surface.
import { useMemo, useState } from 'react'
import type { SubmitEvent } from 'react'
import { AgGridReact } from 'ag-grid-react'
import type { CustomCellRendererProps } from 'ag-grid-react'
import type { ColDef } from 'ag-grid-community'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { api, ApiError } from '../api/client'
import { useMe } from '../api/me'
import { useTicketUrlTemplate } from '../api/meta'
import type { AuditEntryDto } from '../api/model'
import '../lib/agGrid'
import { AttributionCaveat } from '../components/AttributionCaveat'
import { CopyButton } from '../components/CopyButton'
import { Ts } from '../lib/Ts'
import { useUrlFilters } from '../lib/useUrlFilters'
import { ticketHref } from '../lib/ticket'
import { downloadOperationsCsv } from './exportCsv'
import type { LogFilters } from './exportCsv'
import { isoToParts, partsToIso, quickRangeIso, validateWindow } from './logWindow'
import type { WindowParts } from './logWindow'
import { auditOutcomeView } from './outcome'
import { RetryNow, RetryNowNote } from './RetryNow'
import { RetryCheckContext, useRefailedRetries } from './refailedRetries'
import { buildShiftReport, shiftStartIso } from './shiftReport'
import 'ag-grid-community/styles/ag-grid.css'
import 'ag-grid-community/styles/ag-theme-quartz.css'

type Filters = LogFilters

const EMPTY: Filters = { actor: '', action: '', ticketId: '', since: '', until: '', engineId: '' }

// #909: the three quick ranges of the window, in hours back from now.
const QUICK_RANGES = [
  { label: 'Last 1 h', hours: 1 },
  { label: 'Last 24 h', hours: 24 },
  { label: 'Last 7 d', hours: 168 },
]

/**
 * One bound of the window as a date + time pair (house ruling #118: datetime-local traps the
 * keyboard). `value` stays the UTC ISO the filter sends; only an edit rewrites it, so a link's
 * value keeps its seconds. The error, when there is one, is announced with both inputs.
 */
function WindowBound({
  name,
  value,
  error,
  onChange,
}: {
  name: 'Since' | 'Until'
  value: string
  error: string | undefined
  onChange: (value: string) => void
}) {
  const parts = isoToParts(value)
  const errorId = `ops-log-${name.toLowerCase()}-error`
  const input = (part: keyof WindowParts) => (
    <label>
      {name} {part}
      <input
        type={part}
        value={parts[part]}
        aria-invalid={error !== undefined}
        aria-describedby={error !== undefined ? errorId : undefined}
        onChange={(e) => {
          onChange(partsToIso({ ...parts, [part]: e.target.value }))
        }}
      />
    </label>
  )
  return (
    <div>
      <span className="datetime-filter-field">
        {input('date')}
        {input('time')}
      </span>
      {error !== undefined && (
        <div id={errorId} className="error-banner">
          {error}
        </div>
      )}
    </div>
  )
}

async function fetchOperationsLog(filters: Filters): Promise<AuditEntryDto[]> {
  const query: Record<string, string | number> = { limit: 500 }
  for (const [key, value] of Object.entries(filters) as [string, string][]) {
    if (value.trim() !== '') query[key] = value.trim()
  }
  const { data, error, response } = await api.GET('/api/audit', { params: { query } })
  if (data === undefined) throw new ApiError(response.status, error)
  return data
}

export function AuditLogPage() {
  // #662, #908: all six filters live in the URL (the incident episode row's "open in Ops log",
  // a reload, a pasted link). `applied` is what the grid shows; `draft` is what the form holds.
  const [applied, setApplied] = useUrlFilters(EMPTY)
  const [draft, setDraft] = useState<Filters>(applied)
  // The URL changed (Apply, a preset, or a link to this page): the form follows it.
  const appliedKey = JSON.stringify(applied)
  const [seen, setSeen] = useState(appliedKey)
  if (appliedKey !== seen) {
    setSeen(appliedKey)
    setDraft(applied)
  }
  const [exportError, setExportError] = useState<string | null>(null)
  const ticketTemplate = useTicketUrlTemplate()
  const me = useMe()
  // #909: a window the backend would refuse (HTTP 400) is never sent; the error shows at its
  // field. The draft equals the applied filters right after a link or a reload.
  const windowErrors = validateWindow(draft.since, draft.until)
  const appliedWindowOk = Object.keys(validateWindow(applied.since, applied.until)).length === 0
  const log = useQuery({
    queryKey: ['operations-log', applied],
    queryFn: () => fetchOperationsLog(applied),
    enabled: appliedWindowOk,
  })
  // #853, #1000: retries whose instance is in dead-letter again — for the report and the Outcome cell.
  const retryCheck = useRefailedRetries(log.data)

  const columns = useMemo<ColDef<AuditEntryDto>[]>(
    () => [
      // R-UXQ-03: absolute + zone token + relative age; the full UTC ISO rides the
      // native title/aria via <Ts> (which also self-refreshes on the UTC toggle).
      {
        headerName: 'When',
        field: 'ts',
        width: 230,
        sort: 'desc',
        cellRenderer: (p: CustomCellRendererProps<AuditEntryDto>) => (
          <Ts iso={p.data?.ts} relative />
        ),
      },
      { headerName: 'Actor', field: 'actor', width: 130 },
      {
        headerName: 'Action',
        field: 'action',
        width: 170,
        cellRenderer: (p: CustomCellRendererProps<AuditEntryDto>) =>
          p.data === undefined ? null : (
            <span>
              <code>{p.data.action}</code>
              {p.data.breakGlass === true && (
                <span className="status-badge" title="executed under break-glass">
                  break-glass
                </span>
              )}
            </span>
          ),
      },
      {
        headerName: 'Target',
        colId: 'target',
        width: 260,
        cellRenderer: (p: CustomCellRendererProps<AuditEntryDto>) => {
          // #995: the backend names the target, for a configuration action from its payload.
          const target = p.data?.target
          if (target === undefined) return null
          // A target that is not one case (bulk, settings) has no coordinates to link (wire null).
          if (typeof target.instanceId !== 'string' || target.instanceId === '') {
            return <span>{target.label}</span>
          }
          return (
            <Link
              to={`/inspect/${target.engineId ?? ''}/${encodeURIComponent(target.instanceId)}?tab=audit`}
            >
              <code>{target.label}</code>
            </Link>
          )
        },
      },
      {
        headerName: 'Outcome',
        field: 'outcome',
        width: 290,
        // Theme T8 / R-UXQ-05: a VERDICT WORD from the shared outcome vocabulary — never
        // raw store internals like "ok · null" (httpStatus arrives as a wire null).
        cellRenderer: (p: CustomCellRendererProps<AuditEntryDto>) => {
          if (p.data === undefined) return null
          const view = auditOutcomeView(p.data.action, p.data.outcome, p.data.httpStatus)
          return (
            <>
              <span className={`outcome ${view.className}`} title={view.title}>
                {view.label}
              </span>
              <RetryNow entry={p.data} />
            </>
          )
        },
      },
      { headerName: 'Reason', field: 'reason', flex: 1, minWidth: 200, tooltip: true },
      {
        headerName: 'Ticket',
        field: 'ticketId',
        width: 140,
        cellRenderer: (p: CustomCellRendererProps<AuditEntryDto>) => {
          const id = p.data?.ticketId
          if (id === undefined || id === '') return null
          const href = ticketHref(ticketTemplate, id)
          return href !== null ? (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {id}
            </a>
          ) : (
            <span>{id}</span>
          )
        },
      },
    ],
    [ticketTemplate],
  )

  // React 19 types deprecate FormEvent in favor of SubmitEvent for a form's onSubmit.
  const apply = (event: SubmitEvent) => {
    event.preventDefault()
    if (Object.keys(windowErrors).length === 0) setApplied(draft)
  }

  // #909: a quick range replaces the window (open end) and applies the form as it stands.
  const applyQuickRange = (hours: number) => {
    setApplied({ ...draft, since: quickRangeIso(hours, Date.now()), until: '' })
  }

  // R-UXQ-06 (#274): "Copy shift report" copies whatever the grid CURRENTLY shows — if that's
  // a narrower slice than the full log (typically the "My shift" preset: this actor since
  // shift start), the copy confirmation must say so explicitly. A tester previously read the
  // silent copy as if it had just narrowed the grid and mistook the filtered view for the
  // default one; announcing the scope at the moment of copying removes that inference entirely.
  const isMyShiftFilter =
    applied.actor !== '' && applied.actor === (me.data?.username ?? '') && applied.since !== ''
  const isAnyFilterApplied = Object.values(applied).some((value) => value !== '')
  const shiftReportConfirmLabel = isMyShiftFilter
    ? 'Copied · filtered to your shift ✓'
    : isAnyFilterApplied
      ? 'Copied · filtered view, not the full log ✓'
      : undefined

  // R-AUD-05: "my activity, this shift" — the signed-in user since shift start (last 8h).
  const applyMyShift = () => {
    const preset: Filters = { ...EMPTY, actor: me.data?.username ?? '', since: shiftStartIso() }
    setDraft(preset)
    setApplied(preset)
  }

  // R-AUD-08: server-side streaming export of the APPLIED filters (what the grid shows) —
  // through the api client (auth middleware), never a bare href.
  const exportCsv = () => {
    setExportError(null)
    downloadOperationsCsv(applied).catch((cause: unknown) => {
      setExportError(cause instanceof Error ? cause.message : 'export failed')
    })
  }

  return (
    <div className="ops-log-page">
      <header className="ops-log-header">
        <h2>Operations log</h2>
        {/* R-AUD-09: the engine-side history blames the shared service account — warn HERE,
            on the surface people trust for WHO, not only on the per-instance tab. */}
        <AttributionCaveat />
        <form className="ops-log-filters" onSubmit={apply}>
          <label>
            Actor
            <input
              type="text"
              value={draft.actor}
              placeholder="k.meier"
              onChange={(e) => {
                setDraft({ ...draft, actor: e.target.value })
              }}
            />
          </label>
          <label>
            Action
            <input
              type="text"
              value={draft.action}
              placeholder="retry-job / edit-variable / bulk:…"
              onChange={(e) => {
                setDraft({ ...draft, action: e.target.value })
              }}
            />
          </label>
          <label>
            Ticket
            <input
              type="text"
              value={draft.ticketId}
              placeholder="OPS-42"
              onChange={(e) => {
                setDraft({ ...draft, ticketId: e.target.value })
              }}
            />
          </label>
          <WindowBound
            name="Since"
            value={draft.since}
            error={windowErrors.since}
            onChange={(since) => {
              setDraft({ ...draft, since })
            }}
          />
          <WindowBound
            name="Until"
            value={draft.until}
            error={windowErrors.until}
            onChange={(until) => {
              setDraft({ ...draft, until })
            }}
          />
          <label>
            Engine
            <input
              type="text"
              value={draft.engineId}
              placeholder="engine-a"
              onChange={(e) => {
                setDraft({ ...draft, engineId: e.target.value })
              }}
            />
          </label>
          <button type="submit" className="primary ops-log-apply">
            Apply
          </button>
          {QUICK_RANGES.map((range) => (
            <button
              key={range.label}
              type="button"
              className="copy-btn"
              onClick={() => {
                applyQuickRange(range.hours)
              }}
            >
              {range.label}
            </button>
          ))}
          <button
            type="button"
            className="copy-btn"
            title="filter to your own actions since shift start (last 8 hours)"
            onClick={applyMyShift}
          >
            My shift (last 8 h)
          </button>
          <button
            type="button"
            className="copy-btn"
            title="download the applied filters as CSV — newest 10,000 rows, formula-escaped"
            onClick={exportCsv}
            disabled={!appliedWindowOk}
          >
            Export CSV
          </button>
          {log.data !== undefined && (
            <CopyButton
              label="Copy shift report"
              confirmLabel={shiftReportConfirmLabel}
              text={buildShiftReport(
                log.data,
                {
                  actor: applied.actor !== '' ? applied.actor : (me.data?.username ?? ''),
                  sinceIso: applied.since,
                  nowMs: Date.now(),
                  uncheckedRetries: retryCheck.unchecked,
                },
                retryCheck.refailed,
              )}
            />
          )}
        </form>
      </header>
      {exportError !== null && (
        <div className="error-banner" role="alert">
          CSV export failed: {exportError}
        </div>
      )}
      {appliedWindowOk && log.isPending && (
        <div className="zero-state">Loading the operations log…</div>
      )}
      {log.isError && (
        <div className="error-banner" role="alert">
          Operations log unavailable: {log.error.message}
        </div>
      )}
      {log.data !== undefined &&
        (log.data.length === 0 ? (
          <div className="zero-state">No audited actions match these filters.</div>
        ) : (
          <RetryCheckContext value={retryCheck}>
            <RetryNowNote />
            <div className="ag-theme-quartz grid-host ops-log-grid">
              <AgGridReact<AuditEntryDto>
                rowData={log.data}
                columnDefs={columns}
                getRowId={(p) => p.data.id ?? `${p.data.ts ?? ''}${p.data.action ?? ''}`}
                tooltipShowDelay={300}
              />
            </div>
          </RetryCheckContext>
        ))}
    </div>
  )
}
