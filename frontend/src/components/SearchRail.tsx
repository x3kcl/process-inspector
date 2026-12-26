import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import type { SubmitEvent } from 'react'
import {
  catalogIncomplete,
  definitionCatalogQuery,
  useDefinitionCatalog,
} from '../api/definitionCatalog'
import type { EngineDto, InstanceStatus, SearchRequest, SearchResponse } from '../api/model'
import { ALL_STATUSES } from '../api/model'
import { isInactiveLifecycle, lifecycleGloss } from '../lib/enginePolicy'
import { formatCount } from '../lib/format'
import { encodeSearch, hasSearch, parseDefinitionVersion } from '../search/urlState'
import { SaveViewControl } from '../views/SaveViewControl'
import { CopyButton } from './CopyButton'
import {
  MAX_DEFINITION_OPTIONS,
  matchDefinitionKeys,
  type DefinitionKeyOption,
} from './definitionKeyMatch'

interface Props {
  engines: EngineDto[]
  /** Decoded from the URL — the form is only an editor for it. */
  initial: SearchRequest | null
  /** The raw URL search string when one is applied — what "Save current view" names. */
  currentSearch: string | null
  response: SearchResponse | undefined
  busy: boolean
  collapsed: boolean
  onToggle: () => void
  onSubmit: (request: SearchRequest) => void
}

// #246: an all-blank submit would encode an empty URL, decode back to null and fire no
// request at all — indistinguishable on screen from the pre-search zero state. The button
// is disabled-with-reason instead (same doctrine as the results-pane Refresh button and
// the greyed inactive-engine rows): short visible line + long title (SPEC §10a A-copy).
export const BLANK_SEARCH_HINT = 'Every filter is blank — set at least one to enable Search.'
/** The LONG explanation (title) behind the disabled Search button (SPEC A-copy). */
export const BLANK_SEARCH_TITLE =
  'Search is disabled: every filter is blank, so there is nothing to search for and no request would be sent — set at least one filter above (engine, status, definition, time window, error text or variable) to enable it'

const STATUS_LABELS: Record<InstanceStatus, string> = {
  ACTIVE: 'Active',
  SUSPENDED: 'Suspended',
  COMPLETED: 'Completed',
  FAILED: 'Failed (dead-letter)',
  RETRYING: 'Failing (retries left)',
}

interface VariableRow {
  name: string
  operation: string
  value: string
}

/**
 * M2b collapsible filter rail (SPEC §4 Stage 1, §8): AND between categories, OR within
 * one. Collapses to the compiled-criteria chips once a search runs; the echo and the
 * copy-as-cURL block are SERVER-computed presentation — never recomputed here.
 */
export function SearchRail({
  engines,
  initial,
  currentSearch,
  response,
  busy,
  collapsed,
  onToggle,
  onSubmit,
}: Props) {
  if (collapsed) {
    return (
      <aside className="pane pane-search pane-collapsed">
        <button type="button" className="rail-toggle" onClick={onToggle} aria-expanded="false">
          Filters ▸
        </button>
        <div className="criteria-chips">
          {(response?.criteriaEcho ?? []).map((line) => (
            <span key={line} className="criteria-chip">
              {line}
            </span>
          ))}
        </div>
        <SaveViewControl search={currentSearch} />
      </aside>
    )
  }
  return (
    <aside className="pane pane-search">
      <button type="button" className="rail-toggle" onClick={onToggle} aria-expanded="true">
        Filters ▾
      </button>
      <RailForm
        engines={engines}
        initial={initial}
        response={response}
        busy={busy}
        onSubmit={onSubmit}
      />
      <SaveViewControl search={currentSearch} />
      {response !== undefined && <CriteriaPanel response={response} />}
    </aside>
  )
}

function RailForm({
  engines,
  initial,
  response,
  busy,
  onSubmit,
}: Omit<Props, 'collapsed' | 'onToggle' | 'currentSearch'>) {
  const [engineIds, setEngineIds] = useState<string[]>(initial?.engineIds ?? [])
  const [statuses, setStatuses] = useState<InstanceStatus[]>(initial?.statuses ?? [])
  const [definitionKey, setDefinitionKey] = useState(initial?.processDefinitionKey ?? '')
  // #871: a TYPED key may be a fragment. Typing reads the definition catalog once (cached); the
  // submit matches against it. A key that came from the URL is exact already: no read.
  const queryClient = useQueryClient()
  const [keyTyped, setKeyTyped] = useState(false)
  useDefinitionCatalog(keyTyped && definitionKey.trim() !== '')
  const [keyPicks, setKeyPicks] = useState<{ options: DefinitionKeyOption[]; partial: boolean }>()
  // The Search button sits far below the field: move focus to the first pick, which also
  // scrolls the list into view, so the question is never asked off screen.
  const picksRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    picksRef.current?.querySelector('button')?.focus()
  }, [keyPicks])
  // #233: the version filter must round-trip through the form like every other field —
  // a drill-link's version scope silently vanishing on the next rail submit would be the
  // same wrong-target bug the drill fix closed.
  const [definitionVersion, setDefinitionVersion] = useState(
    initial?.definitionVersion !== undefined ? String(initial.definitionVersion) : '',
  )
  const [businessKey, setBusinessKey] = useState(initial?.businessKey ?? '')
  const [businessKeyLike, setBusinessKeyLike] = useState(initial?.businessKeyLike ?? '')
  const [startedAfter, setStartedAfter] = useState(() => splitLocal(initial?.startedAfter))
  const [startedBefore, setStartedBefore] = useState(() => splitLocal(initial?.startedBefore))
  const [failedAfter, setFailedAfter] = useState(() => splitLocal(initial?.failureTimeAfter))
  const [failedBefore, setFailedBefore] = useState(() => splitLocal(initial?.failureTimeBefore))
  const [errorText, setErrorText] = useState(initial?.errorText ?? '')
  const [currentActivity, setCurrentActivity] = useState(initial?.currentActivity ?? '')
  const [sortBy, setSortBy] = useState(initial?.sortBy ?? 'startTime')
  const [variables, setVariables] = useState<VariableRow[]>(
    (initial?.variables ?? []).map((v) => ({
      name: v.name ?? '',
      operation: v.operation ?? 'equals',
      value: typeof v.value === 'string' ? v.value : JSON.stringify(v.value),
    })),
  )

  const toggle = <T,>(list: T[], item: T): T[] =>
    list.includes(item) ? list.filter((x) => x !== item) : [...list, item]

  const buildRequest = (): SearchRequest => {
    const usedVariables = variables.filter((v) => v.name !== '')
    return {
      engineIds: engineIds.length > 0 ? engineIds : undefined,
      statuses: statuses.length > 0 ? statuses : undefined,
      processDefinitionKey: definitionKey || undefined,
      // Strict parse (#233 review): "42.9"/"42xyz" must never silently become v42.
      definitionVersion: parseDefinitionVersion(definitionVersion),
      businessKey: businessKey || undefined,
      businessKeyLike: businessKeyLike || undefined,
      startedAfter: localToIso(startedAfter),
      startedBefore: localToIso(startedBefore),
      failureTimeAfter: localToIso(failedAfter),
      failureTimeBefore: localToIso(failedBefore),
      errorText: errorText || undefined,
      currentActivity: currentActivity || undefined,
      sortBy: sortBy === 'startTime' ? undefined : sortBy,
      variables:
        usedVariables.length > 0
          ? usedVariables.map((v) => ({ name: v.name, operation: v.operation, value: v.value }))
          : undefined,
    }
  }

  // #246: "blank" is defined by the SAME codec that decides whether a search fires —
  // a request that encodes to zero owned params is exactly one that would never run
  // (hasSearch() is false, useSearchResults stays disabled). Note this deliberately
  // tracks the ENCODED form: a lone non-default sort or engine tick DOES fire a search
  // today, so it keeps the button live.
  const blank = !hasSearch(encodeSearch(buildRequest()))

  // React 19 types deprecate FormEvent in favor of SubmitEvent for a form's onSubmit.
  const submit = (event: SubmitEvent) => {
    event.preventDefault()
    // Guard the handler too: programmatic/implicit submission (form.requestSubmit,
    // dispatched submit events) does not consult the button's disabled state.
    if (blank) return
    const request = buildRequest()
    if (!keyTyped || request.processDefinitionKey === undefined) {
      onSubmit(request)
      return
    }
    // #871: the engine filter is exact, so the request always carries a real key: the typed
    // value when it is one (or nothing matches, or the catalog has not answered — the submit
    // never waits), the only match when there is exactly one; several ask instead of guessing.
    // An incomplete catalog (capped, or an engine did not answer) proves nothing about a value
    // it does not list: the typed value may be a real key, so even one match only asks.
    // Read from the cache, not from the last render: the answer may have landed since.
    const catalog = queryClient.getQueryData(definitionCatalogQuery.queryKey)
    const typed = request.processDefinitionKey.trim()
    const options = matchDefinitionKeys(typed, catalog?.definitions ?? [])
    const partial = catalogIncomplete(catalog)
    const exact = options.length === 1 && options[0].key === typed
    if (options.length > 1 || (options.length === 1 && partial && !exact)) {
      setKeyPicks({ options, partial })
      return
    }
    submitWithKey(request, options[0]?.key ?? request.processDefinitionKey)
  }

  const submitWithKey = (request: SearchRequest, key: string) => {
    setDefinitionKey(key)
    setKeyTyped(false)
    setKeyPicks(undefined)
    onSubmit({ ...request, processDefinitionKey: key })
  }

  // §8 facets: counts only for statuses the executed plan could observe; any count under
  // truncation/engine failure is a lower bound and rendered as "≥ n" (iron rule).
  const facet = (status: InstanceStatus): string => {
    const count = response?.statusCounts?.[status]
    if (count === undefined) return ''
    const lower = Object.values(response?.perEngine ?? {}).some(
      (r) => r.ok !== true || r.dlqScan !== undefined || r.failingScan !== undefined,
    )
    return ` (${lower ? '≥ ' : ''}${formatCount(count)})`
  }

  return (
    <form className="search-panel" onSubmit={submit}>
      <h2>Search</h2>

      <fieldset>
        <legend>Engines (all when none checked)</legend>
        {engines.map((engine) => {
          // W1#4 (theme T6, R-SEM-17): the engines list now includes non-active engines —
          // greyed-with-reason here (not searchable), never silently omitted. Still
          // un-tickable if a stale URL selection carries one.
          const inactive = isInactiveLifecycle(engine.lifecycle)
          const checked = engine.id !== undefined && engineIds.includes(engine.id)
          return (
            <label
              key={engine.id}
              className={`check-row${inactive ? ' check-row-gated' : ''}`}
              title={
                inactive && engine.lifecycle !== undefined
                  ? `Not searchable: ${lifecycleGloss(engine.lifecycle)}`
                  : undefined
              }
            >
              <input
                type="checkbox"
                checked={checked}
                disabled={inactive && !checked}
                onChange={() => {
                  if (engine.id !== undefined) setEngineIds(toggle(engineIds, engine.id))
                }}
              />
              {engine.name ?? engine.id}
              {inactive ? (
                <span className="health-down"> ({engine.lifecycle} — not searchable)</span>
              ) : (
                engine.reachable !== true && <span className="health-down"> (unreachable)</span>
              )}
            </label>
          )
        })}
      </fieldset>

      <fieldset>
        <legend>Status</legend>
        {ALL_STATUSES.map((status) => (
          <label key={status} className="check-row">
            <input
              type="checkbox"
              checked={statuses.includes(status)}
              onChange={() => {
                setStatuses(toggle(statuses, status))
              }}
            />
            {STATUS_LABELS[status]}
            {facet(status)}
          </label>
        ))}
      </fieldset>

      <fieldset>
        <legend>Process</legend>
        <label>
          Definition key
          <input
            value={definitionKey}
            onChange={(e) => {
              setDefinitionKey(e.target.value)
              setKeyTyped(true)
              setKeyPicks(undefined)
            }}
            placeholder="orderFulfilment"
            title="An exact definition key, or part of a key or name — a part is matched against the deployed definitions when you search"
          />
        </label>
        {keyPicks !== undefined && (
          <>
            <div
              ref={picksRef}
              className="definition-key-picks"
              role="group"
              aria-label="Matching definitions"
            >
              <p className="rail-hint">
                “{definitionKey.trim()}” matches{' '}
                {keyPicks.options.length === 1
                  ? '1 definition — pick it or use the value as typed'
                  : `${String(keyPicks.options.length)} definitions — pick one`}
                {keyPicks.options.length > MAX_DEFINITION_OPTIONS &&
                  ` (first ${String(MAX_DEFINITION_OPTIONS)} shown, type more to narrow)`}
                {keyPicks.partial &&
                  '; these are the first matches only, the definition list was capped'}
                :
              </p>
              {keyPicks.options.slice(0, MAX_DEFINITION_OPTIONS).map((option) => (
                <button
                  key={option.key}
                  type="button"
                  onClick={() => {
                    submitWithKey(buildRequest(), option.key)
                  }}
                >
                  {option.name === undefined ? option.key : `${option.key} — ${option.name}`}
                </button>
              ))}
            </div>
            {/* Outside the group: this is not one of the matching definitions. */}
            <button
              type="button"
              className="definition-key-as-typed"
              onClick={() => {
                submitWithKey(buildRequest(), definitionKey.trim())
              }}
            >
              Use “{definitionKey.trim()}” as typed
            </button>
          </>
        )}
        <label>
          Definition version
          <input
            type="number"
            min={1}
            step={1}
            value={definitionVersion}
            onChange={(e) => {
              setDefinitionVersion(e.target.value)
            }}
            placeholder="42"
            title="Scope to one deployed version of the definition key above (requires a definition key)"
          />
        </label>
        <label>
          Business key (exact)
          <input
            value={businessKey}
            onChange={(e) => {
              setBusinessKey(e.target.value)
            }}
            placeholder="ORD-4711"
          />
        </label>
        <label>
          Business key contains
          <input
            value={businessKeyLike}
            onChange={(e) => {
              setBusinessKeyLike(e.target.value)
            }}
            placeholder="ORD-"
            title="Upper and lower case are the same — an older engine that cannot do that is named on the result"
          />
        </label>
        <label>
          Current activity
          <input
            value={currentActivity}
            onChange={(e) => {
              setCurrentActivity(e.target.value)
            }}
            placeholder="chargeCard"
          />
        </label>
        <label>
          Error text
          <input
            value={errorText}
            onChange={(e) => {
              setErrorText(e.target.value)
            }}
            placeholder="SocketTimeout"
          />
        </label>
      </fieldset>

      <fieldset>
        <legend>Started</legend>
        <DateTimeFilterField label="After" value={startedAfter} onChange={setStartedAfter} />
        <DateTimeFilterField label="Before" value={startedBefore} onChange={setStartedBefore} />
      </fieldset>

      <fieldset>
        <legend>Failure time</legend>
        <DateTimeFilterField label="After" value={failedAfter} onChange={setFailedAfter} />
        <DateTimeFilterField label="Before" value={failedBefore} onChange={setFailedBefore} />
      </fieldset>

      <fieldset>
        <legend>Variables</legend>
        {variables.length > 0 && (
          <p className="rail-hint">Variable search is unindexed — narrow by definition.</p>
        )}
        {variables.map((variable, i) => (
          <div key={i} className="var-row">
            <input
              placeholder="name"
              aria-label={`variable ${String(i + 1)} name`}
              value={variable.name}
              onChange={(e) => {
                setVariables(
                  variables.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)),
                )
              }}
            />
            <select
              aria-label={`variable ${String(i + 1)} operation`}
              value={variable.operation}
              onChange={(e) => {
                setVariables(
                  variables.map((x, j) => (j === i ? { ...x, operation: e.target.value } : x)),
                )
              }}
            >
              <option value="equals">=</option>
              <option value="like">like</option>
              <option value="greaterThan">&gt;</option>
              <option value="lessThan">&lt;</option>
            </select>
            <input
              placeholder="value"
              aria-label={`variable ${String(i + 1)} value`}
              value={variable.value}
              onChange={(e) => {
                setVariables(
                  variables.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)),
                )
              }}
            />
            <button
              type="button"
              aria-label={`remove variable ${String(i + 1)}`}
              onClick={() => {
                setVariables(variables.filter((_, j) => j !== i))
              }}
            >
              ✕
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() => {
            setVariables([...variables, { name: '', operation: 'equals', value: '' }])
          }}
        >
          + variable filter
        </button>
      </fieldset>

      <fieldset>
        <legend>Sort</legend>
        <label>
          Order by
          <select
            value={sortBy}
            onChange={(e) => {
              setSortBy(e.target.value)
            }}
          >
            <option value="startTime">Start time (newest first)</option>
            <option value="failureTime">Failure time (newest first)</option>
          </select>
        </label>
      </fieldset>

      {blank && (
        <p id="blank-search-hint" className="rail-hint" title={BLANK_SEARCH_TITLE}>
          {BLANK_SEARCH_HINT}
        </p>
      )}
      <button
        type="submit"
        className="primary"
        disabled={busy || blank}
        title={blank ? BLANK_SEARCH_TITLE : undefined}
        aria-describedby={blank ? 'blank-search-hint' : undefined}
      >
        {busy ? 'Searching…' : 'Search'}
      </button>
    </form>
  )
}

/** Server-computed presentation (SearchResponse.criteriaEcho / .curl) — rendered verbatim. */
function CriteriaPanel({ response }: { response: SearchResponse }) {
  const curl = response.curl
  return (
    <div className="criteria-panel">
      <h3>Compiled criteria</h3>
      <ul className="criteria-echo">
        {(response.criteriaEcho ?? []).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {curl !== undefined && (
        <>
          <h3>
            As cURL <CopyButton text={curl} />
          </h3>
          <pre className="curl-block">
            <code>{curl}</code>
          </pre>
        </>
      )}
    </div>
  )
}

/**
 * Sev2 usability cluster (#118 item 3): a single `type="datetime-local"` control's internal
 * date+time+AM/PM sub-segments trap keyboard Tab navigation when the field starts empty (a
 * native browser quirk, not app code — confirmed via no custom focus/keydown handling
 * anywhere near these fields). Two plain `type="date"` + `type="time"` inputs have far fewer
 * sub-segments each, so Tab reliably exits to the next control.
 */
export interface LocalDateTime {
  date: string
  time: string
}

function DateTimeFilterField({
  label,
  value,
  onChange,
}: {
  label: string
  value: LocalDateTime
  onChange: (value: LocalDateTime) => void
}) {
  return (
    <span className="datetime-filter-field">
      <label>
        {label} date
        <input
          type="date"
          value={value.date}
          onChange={(e) => {
            onChange({ ...value, date: e.target.value })
          }}
        />
      </label>
      <label>
        {label} time
        <input
          type="time"
          value={value.time}
          onChange={(e) => {
            onChange({ ...value, time: e.target.value })
          }}
        />
      </label>
    </span>
  )
}

export function splitLocal(iso: string | undefined): LocalDateTime {
  if (iso === undefined) return { date: '', time: '' }
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return { date: '', time: '' }
  const pad = (n: number) => String(n).padStart(2, '0')
  return {
    date: `${String(parsed.getFullYear())}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`,
    time: `${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`,
  }
}

export function localToIso({ date, time }: LocalDateTime): string | undefined {
  if (date === '') return undefined
  const parsed = new Date(`${date}T${time === '' ? '00:00' : time}`)
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString()
}
