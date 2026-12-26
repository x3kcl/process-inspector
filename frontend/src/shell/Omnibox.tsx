import { useState } from 'react'
import type { SubmitEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { useMutation } from '@tanstack/react-query'
import { catalogIncomplete, useDefinitionCatalog } from '../api/definitionCatalog'
import type { EngineDto, ResolveMatch, ResolveResponse } from '../api/model'
import { resolveQuery } from '../api/queries'
import { useEngines } from '../api/useEngines'
import { MAX_DEFINITION_OPTIONS, matchDefinitionKeys } from '../components/definitionKeyMatch'
import { StatusChip } from '../components/StatusChip'
import { uncoveredClause } from '../lib/coverage'
import { encodeSearch } from '../search/urlState'
import { classifyOmniboxInput, decideResolveNavigation, summarizeReachability } from './omnibox'

/**
 * The global "paste anything" input, pinned in the header on every stage (SPEC §4).
 * engine:id composites open Stage 2 directly; everything else goes through GET
 * /api/resolve (R-SEM-04): one exact ID match navigates, business keys land on a
 * pre-filtered search, ambiguity renders an explicit picker — never a guess.
 */
/** `enginesEnabled`: false until GET /api/me says the user may read the fleet (#758); the box mounts at once so ⌘K works. */
export function Omnibox({ enginesEnabled = true }: { enginesEnabled?: boolean }) {
  const navigate = useNavigate()
  const engines = useEngines(enginesEnabled)
  const [value, setValue] = useState('')
  const [panel, setPanel] = useState<ResolveResponse>()

  const resolver = useMutation({
    mutationFn: resolveQuery,
    onSuccess: (response) => {
      const decision = decideResolveNavigation(response)
      switch (decision.kind) {
        case 'navigate':
          finish(`/inspect/${decision.engineId}/${encodeURIComponent(decision.processInstanceId)}`)
          return
        case 'search-business-key':
          finish(`/search?${encodeSearch({ businessKey: decision.businessKey }).toString()}`)
          return
        default:
          // disambiguate & not-found both render the panel — with the honesty line.
          setPanel(response)
      }
    },
  })

  const finish = (to: string) => {
    setPanel(undefined)
    setValue('')
    void navigate(to)
  }

  // React 19 types deprecate FormEvent in favor of SubmitEvent for a form's onSubmit.
  const submit = (event: SubmitEvent) => {
    event.preventDefault()
    const engineIds = (engines.data ?? [])
      .map((engine) => engine.id)
      .filter((id): id is string => id !== undefined)
    const target = classifyOmniboxInput(value, engineIds)
    if (target === null) return
    if (target.kind === 'inspect') {
      finish(`/inspect/${target.engineId}/${encodeURIComponent(target.instanceId)}`)
      return
    }
    setPanel(undefined)
    resolver.mutate(target.query)
  }

  return (
    <form className="omnibox" onSubmit={submit} role="search">
      <input
        id="omnibox"
        value={value}
        onChange={(event) => {
          setValue(event.target.value)
          setPanel(undefined)
        }}
        placeholder="Paste an ID or business key — ⌘K"
        aria-label="Resolve any pasted ID across engines, or search a business key"
        title={
          'Paste a composite "engine:id", a raw process/execution/task/job ID, or a ' +
          'business key — resolved across all reachable engines.'
        }
      />
      {resolver.isPending && <span className="omnibox-pending">resolving…</span>}
      {resolver.isError && (
        <div className="omnibox-panel error-banner" role="alert">
          Resolve failed: {resolver.error.message}
        </div>
      )}
      {panel !== undefined && (
        <ResolvePanel
          response={panel}
          registeredEngines={engines.data}
          onPick={(match) => {
            if (match.engineId !== undefined && match.processInstanceId !== undefined) {
              finish(`/inspect/${match.engineId}/${encodeURIComponent(match.processInstanceId)}`)
            }
          }}
          onSearchKey={(businessKey) => {
            finish(`/search?${encodeSearch({ businessKey }).toString()}`)
          }}
          onNavigate={() => {
            setPanel(undefined)
            setValue('')
          }}
        />
      )}
    </form>
  )
}

const KIND_LABELS: Record<string, string> = {
  PROCESS_INSTANCE: 'process instance',
  EXECUTION: 'execution',
  TASK: 'task',
  JOB: 'job',
  BUSINESS_KEY: 'business key',
  CMMN_CASE: 'CMMN case',
}

/**
 * #871: what else the text may be when no ID or exact business key matched — part of a business
 * key (the search's "contains" filter) or part of a process definition's key or name, matched
 * here against the cached definition catalog.
 */
function NotFoundFallbacks({ query, onNavigate }: { query: string; onNavigate: () => void }) {
  const text = query.trim()
  const catalog = useDefinitionCatalog(text !== '')
  if (text === '') return null
  const definitions = matchDefinitionKeys(text, catalog.data?.definitions ?? [])
  const shown = definitions.slice(0, MAX_DEFINITION_OPTIONS)
  const note = [
    catalog.isPending ? 'Checking process definitions…' : '',
    catalog.isError ? 'Process definitions could not be checked.' : '',
    catalog.isSuccess && definitions.length === 0 ? `No process definition matches “${text}”.` : '',
    definitions.length > shown.length
      ? `Showing the first ${String(shown.length)} of ${String(definitions.length)} matching definitions.`
      : '',
    catalogIncomplete(catalog.data)
      ? 'These are the first matches only: the definition list was capped or an engine did not answer.'
      : '',
  ]
    .filter((line) => line !== '')
    .join(' ')
  return (
    <>
      <ul className="omnibox-matches">
        <li>
          <Link
            className="omnibox-match"
            to={`/search?${encodeSearch({ businessKeyLike: text }).toString()}`}
            onClick={onNavigate}
          >
            <strong>Search business keys containing “{text}”</strong>
          </Link>
        </li>
        {shown.map((definition) => (
          <li key={definition.key}>
            <Link
              className="omnibox-match"
              to={`/search?${encodeSearch({ processDefinitionKey: definition.key }).toString()}`}
              onClick={onNavigate}
            >
              <span className="match-kind">definition</span>
              <span>
                Search instances of <code>{definition.key}</code>
              </span>
              {definition.name !== undefined && (
                <span className="value-muted">{definition.name}</span>
              )}
            </Link>
          </li>
        ))}
      </ul>
      {note !== '' && <p className="omnibox-note">{note}</p>}
    </>
  )
}

/** The disambiguation dropdown: kind + engine + status per match, honesty line below. */
function ResolvePanel({
  response,
  registeredEngines,
  onPick,
  onSearchKey,
  onNavigate,
}: {
  response: ResolveResponse
  /** The full registry display list — so the honesty line can name engines NOT probed (#236). */
  registeredEngines?: readonly EngineDto[]
  onPick: (match: ResolveMatch) => void
  onSearchKey: (businessKey: string) => void
  onNavigate: () => void
}) {
  const matches = response.matches ?? []
  const reachability = summarizeReachability(response, registeredEngines)
  return (
    <div className="omnibox-panel" role="region" aria-label="Resolve results">
      {matches.length === 0 ? (
        // #998: the way on leads; that nothing matched as a whole is the note below it.
        <>
          <NotFoundFallbacks query={response.query ?? ''} onNavigate={onNavigate} />
          <p className="omnibox-note">
            No ID and no whole business key matches “{response.query}” on any reachable engine
            {(reachability.unreachable.length > 0 ||
              reachability.outOfScope.length > 0 ||
              reachability.uncovered.length > 0) &&
              ' — but some registered engines were not searched (below)'}
            .
          </p>
        </>
      ) : (
        <ul className="omnibox-matches">
          {matches.map((match, index) => {
            // A CMMN case now has a read-only detail route (Case Inspector Phase 2): navigate to
            // /case/{engineId}/{caseId}. The match carries no compositeId/processInstanceId (it's a
            // case, not a process instance), so the route is built from engineId + matchedId (the
            // case id) directly. Honesty preserved: the row is labelled read-only.
            if (match.kind === 'CMMN_CASE' && match.engineId !== undefined) {
              return (
                <li key={`cmmn:${match.matchedId ?? ''}:${String(index)}`}>
                  <Link
                    className="omnibox-match"
                    to={`/case/${match.engineId}/${encodeURIComponent(match.matchedId ?? '')}`}
                    onClick={onNavigate}
                    title="Open the read-only case detail (diagram + plan-item timeline)"
                  >
                    <span className="match-kind">{KIND_LABELS.CMMN_CASE}</span>
                    <span className="engine-name">{match.engineId}</span>
                    <code className="composite-id">{match.matchedId}</code>
                    {match.definitionKey !== undefined && (
                      <span className="value-muted">{match.definitionKey}</span>
                    )}
                    <span className="value-muted">open the read-only case detail</span>
                  </Link>
                </li>
              )
            }
            return (
              <li key={`${match.compositeId ?? ''}:${match.kind ?? ''}:${String(index)}`}>
                <button
                  type="button"
                  className="omnibox-match"
                  onClick={() => {
                    if (match.kind === 'BUSINESS_KEY') {
                      onSearchKey(match.businessKey ?? response.query ?? '')
                    } else {
                      onPick(match)
                    }
                  }}
                >
                  <span className="match-kind">{KIND_LABELS[match.kind ?? ''] ?? match.kind}</span>
                  <span className="engine-name">{match.engineId}</span>
                  <code className="composite-id">{match.compositeId}</code>
                  <StatusChip
                    status={match.status}
                    flags={match.flags}
                    engineId={match.engineId}
                    instanceId={match.processInstanceId}
                  />
                  {match.businessKey !== undefined && (
                    <code className="hier-key">{match.businessKey}</code>
                  )}
                  {match.definitionKey !== undefined && (
                    <span className="value-muted">
                      {match.definitionKey}
                      {match.definitionVersion !== undefined &&
                        ` v${String(match.definitionVersion)}`}
                    </span>
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      )}
      <p className="omnibox-reachability">
        resolved against {reachability.reached} of {reachability.total} engines
        {reachability.unreachable.map((probe) => (
          <span key={probe.engineId} className="health-down">
            {' '}
            · {probe.engineId} unreachable ({probe.error})
          </span>
        ))}
        {/* S2 (R-SAFE-17, #300): an explicitly-named engine outside the caller's read scope —
            rendered distinctly from "unreachable" (the engine is fine, the caller just can't
            see it), never merged into the generic error wording. */}
        {reachability.outOfScope.map((probe) => (
          <span key={probe.engineId} className="health-down">
            {' '}
            · {probe.engineId} is outside your access scope
          </span>
        ))}
        {/* #236: engines registered but never probed (non-active lifecycle) — named in the
            SAME line, so "3 of 3 engines" can never read exhaustive while more exist. */}
        {reachability.uncovered.length > 0 && (
          <span className="health-down">{uncoveredClause(reachability.uncovered, 'checked')}</span>
        )}
      </p>
    </div>
  )
}
