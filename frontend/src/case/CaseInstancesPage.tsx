// The list of case instances (#991): the way to a case without knowing its id. The running count on
// the Cases page opens it for one definition version. Filters live in the URL (state, engine, key,
// definition, businessKey, sort); the engine applies them. An engine that was not read, ignored a
// filter or has no CMMN is named, never counted as empty.
import { keepPreviousData, useInfiniteQuery, type InfiniteData } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { api, ApiError } from '../api/client'
import type { components } from '../api/schema'
import { useEngines } from '../api/useEngines'
import { DataTable, formatSort, parseSort, type Column } from '../components/DataTable'
import { QueryState } from '../components/QueryState'
import { Ts } from '../lib/Ts'
import { useUrlFilters } from '../lib/useUrlFilters'
import { Breadcrumbs } from '../shell/Breadcrumbs'
import './CasesPage.css'

type CaseList = components['schemas']['CaseInstanceList']
type Row = components['schemas']['CaseInstanceRow']
type EngineAnswer = components['schemas']['CaseInstanceEngine']

const DEFAULTS = {
  state: 'running',
  engine: '',
  key: '',
  definition: '',
  businessKey: '',
  sort: '',
}
type Filters = typeof DEFAULTS

function rowKey(row: Row): string {
  return `${row.engineId ?? ''}-${row.caseInstanceId ?? ''}`
}

/** Epoch milliseconds, so stamps with different offsets still sort by instant. */
function epoch(iso: string | undefined): number | null {
  const ms = Date.parse(iso ?? '')
  return Number.isNaN(ms) ? null : ms
}

const COLUMNS: Column<Row>[] = [
  {
    id: 'case',
    header: 'Case',
    cell: (row) => (
      <Link to={`/case/${row.engineId ?? ''}/${encodeURIComponent(row.caseInstanceId ?? '')}`}>
        {row.caseInstanceId}
      </Link>
    ),
  },
  {
    id: 'businessKey',
    header: 'Business key',
    cell: (row) => row.businessKey ?? '—',
    sortValue: (row) => row.businessKey,
  },
  { id: 'state', header: 'State', cell: (row) => row.state, sortValue: (row) => row.state },
  {
    id: 'started',
    header: 'Started',
    cell: (row) => (row.startTime == null ? '—' : <Ts iso={row.startTime} />),
    sortValue: (row) => epoch(row.startTime),
  },
  {
    id: 'definition',
    header: 'Definition',
    cell: (row) =>
      row.caseDefinitionKey == null
        ? (row.caseDefinitionId ?? '—')
        : `${row.caseDefinitionKey} v${String(row.caseDefinitionVersion ?? '?')}`,
    sortValue: (row) => row.caseDefinitionKey,
  },
  { id: 'engine', header: 'Engine', cell: (row) => row.engineId, sortValue: (row) => row.engineId },
]

const ENDED: Column<Row> = {
  id: 'ended',
  header: 'Ended',
  cell: (row) => (row.endTime == null ? '—' : <Ts iso={row.endTime} />),
  sortValue: (row) => epoch(row.endTime),
}

/** The pages as one: every case once, and what each engine answered on the last page. */
function joined(data: InfiniteData<CaseList>) {
  const rows = new Map<string, Row>()
  // The total of an engine that drops out later stays, as its rows do.
  const totals = new Map<string | undefined, number>()
  for (const page of data.pages) {
    for (const row of page.rows ?? []) rows.set(rowKey(row), row)
    for (const answer of page.engines ?? []) {
      if (answer.outcome === 'READ') totals.set(answer.engineId, answer.total ?? 0)
    }
  }
  return {
    rows: [...rows.values()],
    engines: data.pages.at(-1)?.engines ?? [],
    total: totals.size === 0 ? undefined : [...totals.values()].reduce((sum, n) => sum + n, 0),
  }
}

/** Why an engine's cases are not in the list; undefined when they are. */
function missing(answer: EngineAnswer): string | undefined {
  switch (answer.outcome) {
    case 'NO_CMMN':
      return 'CMMN cases are not available on this engine.'
    case 'FILTER_IGNORED':
      return 'left out. This engine did not apply a filter you set, so its cases are not shown.'
    case 'FAILED':
      return `not read. ${answer.error ?? 'unreachable'}`
    default:
      return undefined
  }
}

/** What an empty result means: the filters, and the engines that answered. */
function nothingFound(filters: Filters, engines: EngineAnswer[]): string {
  const read = engines.filter((answer) => answer.outcome === 'READ').map((a) => a.engineId)
  if (read.length === 0) return 'No engine was read.'
  const wanted = [
    filters.key !== '' && `case definition key ${filters.key}`,
    filters.definition !== '' && `definition version ${filters.definition}`,
    filters.businessKey !== '' && `business key ${filters.businessKey}`,
  ].filter((part) => part !== false)
  const having = wanted.length === 0 ? '' : ` with ${wanted.join(' and ')}`
  return `No ${filters.state} cases${having} on ${read.join(', ')}.`
}

export function CaseInstancesPage() {
  const [filters, setFilters] = useUrlFilters(DEFAULTS)
  const engines = useEngines()
  // The two typed filters are drafts until Apply, Enter or a select change; a URL change resets them.
  const [draft, setDraft] = useState({ key: filters.key, businessKey: filters.businessKey })
  const [seen, setSeen] = useState(filters)
  if (filters !== seen) {
    setSeen(filters)
    setDraft({ key: filters.key, businessKey: filters.businessKey })
  }
  function apply(patch: Partial<Filters>) {
    const next = { key: draft.key.trim(), businessKey: draft.businessKey.trim(), ...patch }
    // A definition version belongs to one key on one engine.
    const other =
      next.key !== filters.key || (patch.engine !== undefined && patch.engine !== filters.engine)
    setFilters(other ? { ...next, definition: '' } : next)
  }
  const { state, engine, key, definition, businessKey } = filters
  const query = useInfiniteQuery({
    queryKey: ['cases', state, engine, key, definition, businessKey],
    initialPageParam: '',
    getNextPageParam: (last: CaseList) => last.nextCursor,
    select: joined,
    queryFn: async ({ pageParam }): Promise<CaseList> => {
      const { data, error, response } = await api.GET('/api/cases', {
        params: {
          query: {
            state,
            ...(engine === '' ? {} : { engineId: engine }),
            ...(key === '' ? {} : { caseDefinitionKey: key }),
            ...(definition === '' ? {} : { caseDefinitionId: definition }),
            ...(businessKey === '' ? {} : { businessKey }),
            ...(pageParam === '' ? {} : { cursor: pageParam }),
          },
        },
      })
      if (data === undefined) throw new ApiError(response.status, error)
      return data
    },
    placeholderData: keepPreviousData,
  })
  const columns = useMemo(() => (state === 'ended' ? [...COLUMNS, ENDED] : COLUMNS), [state])
  const engineIds = new Set((engines.data ?? []).flatMap((dto) => (dto.id == null ? [] : [dto.id])))
  if (engine !== '') engineIds.add(engine)
  const total = query.data?.total
  return (
    <section>
      <Breadcrumbs segments={[{ label: 'Cases', to: '/cases' }, { label: 'Case instances' }]} />
      <h1>Case instances</h1>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          apply({})
        }}
      >
        <label>
          State{' '}
          <select
            value={state}
            onChange={(event) => {
              apply({ state: event.target.value })
            }}
          >
            <option value="running">running</option>
            <option value="ended">ended</option>
          </select>
        </label>{' '}
        <label>
          Engine{' '}
          <select
            value={engine}
            onChange={(event) => {
              apply({ engine: event.target.value })
            }}
          >
            <option value="">All engines</option>
            {[...engineIds].map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        </label>{' '}
        <label>
          Case definition key{' '}
          <input
            value={draft.key}
            onChange={(event) => {
              setDraft({ ...draft, key: event.target.value })
            }}
          />
        </label>{' '}
        <label>
          Business key{' '}
          <input
            value={draft.businessKey}
            onChange={(event) => {
              setDraft({ ...draft, businessKey: event.target.value })
            }}
          />
        </label>{' '}
        <button type="submit">Apply filters</button>
      </form>
      <p className="muted">Both keys must match exactly.</p>
      {definition !== '' && (
        <p>
          Only cases of the case definition version <code>{definition}</code>.{' '}
          <Link className="cases-link" to={`/cases/instances?${allVersions(filters)}`}>
            Show all versions
          </Link>
        </p>
      )}
      {(query.data?.engines ?? []).map((answer) => {
        const why = missing(answer)
        return (
          why !== undefined && (
            <p key={answer.engineId} role="status">
              {answer.engineId}: {why}
            </p>
          )
        )
      })}
      <QueryState query={query} loading="Loading cases…">
        {(data) => (
          <DataTable
            caption="Case instances"
            className="versions-table"
            columns={columns}
            rows={data.rows}
            rowKey={rowKey}
            empty={nothingFound(filters, data.engines)}
            sort={parseSort(filters.sort)}
            onSortChange={(sort) => {
              setFilters({ sort: formatSort(sort) })
            }}
          />
        )}
      </QueryState>
      {total !== undefined && (
        <p className="muted">
          Showing {query.data?.rows.length} of {total} cases.{' '}
          {query.hasNextPage && (
            <button
              type="button"
              disabled={query.isFetching}
              onClick={() => {
                void query.fetchNextPage()
              }}
            >
              {query.isFetchingNextPage ? 'Loading more cases…' : 'Load more cases'}
            </button>
          )}
        </p>
      )}
    </section>
  )
}

/** The filters as a query string, without the version. */
function allVersions(filters: Filters): string {
  return new URLSearchParams(
    Object.entries({ ...filters, definition: '' }).filter(
      ([name, value]) => value !== DEFAULTS[name as keyof Filters],
    ),
  ).toString()
}
