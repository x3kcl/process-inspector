// Cross-engine definition catalog (#483). VIEWER read. Counts are floors when the
// response says so. On the list kit (P-31-defs, #910): key, name, latest-only and sort live
// in the URL (useUrlFilters), typing reaches the request after 400 ms or at once on Enter,
// and the engines' rows of one definition key and kind are shown as ONE table row.
// Kind (#924) is a URL filter too (?kind=BPMN|CMMN), applied to the rows in the browser.
// Failed and Oldest failure (P-34b, #913) come from the Stage-0 triage the landing page
// already caches: one request per page, joined on engine + key + version of the rows shown.
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { api, ApiError } from '../api/client'
import type { components } from '../api/schema'
import { DataTable, formatSort, parseSort, type Column } from '../components/DataTable'
import { QueryState } from '../components/QueryState'
import { Ts } from '../lib/Ts'
import { useDebouncedValue } from '../lib/useDebouncedValue'
import { useUrlFilters } from '../lib/useUrlFilters'
import { useTriage } from '../triage/useTriage'
import './catalog.css'

type Catalog = components['schemas']['DefinitionCatalogResponse']
type Row = components['schemas']['CatalogDefinition']
type Triage = components['schemas']['TriageDashboardResponse']

/** Failed instances of the versions a row shows; null for a case definition. */
interface Failed {
  /** null = unknown: no engine of the row has a triage answer. */
  count: number | null
  /** The count is a lower bound: a capped dead-letter scan, or an engine without an answer. */
  floor: boolean
  oldest: string | null
}

/** Every engine's versions of one definition key and kind. */
interface Group {
  id: string
  kind: Row['kind']
  key: string
  name: string | undefined
  rows: Row[]
  failed: Failed | null
}

function failedOf(rows: Row[], triage: Triage | undefined): Failed {
  const failed: Failed = { count: null, floor: false, oldest: null }
  let unknown = false
  for (const row of rows) {
    const leg = triage?.perEngine?.[row.engineId ?? '']
    const failures = triage?.definitionFailures?.[row.engineId ?? '']
    if (leg?.ok !== true || failures == null) {
      unknown = true
      continue
    }
    const match = failures.find((entry) => entry.key === row.key && entry.version === row.version)
    failed.count = (failed.count ?? 0) + (match?.failedInstances ?? 0)
    // dlqScan is the marker every engine sends; deadletterTruncated stays false before 6.8.
    if (leg.deadletterTruncated === true || leg.dlqScan?.startsWith('truncated') === true)
      failed.floor = true
    const stamp = match?.oldestFailedJobCreated
    if (stamp != null && (failed.oldest === null || Date.parse(stamp) < Date.parse(failed.oldest)))
      failed.oldest = stamp
  }
  if (unknown && failed.count !== null) failed.floor = true
  return failed
}

function groupRows(rows: Row[], triage: Triage | undefined): Group[] {
  const groups = new Map<string, Group>()
  for (const row of rows) {
    const id = `${row.kind ?? ''}/${row.key ?? ''}`
    let group = groups.get(id)
    if (group === undefined) {
      group = { id, kind: row.kind, key: row.key ?? '', name: undefined, rows: [], failed: null }
      groups.set(id, group)
    }
    group.name ??= row.name ?? undefined
    group.rows.push(row)
  }
  // Dead-letter jobs of a case are not process failures: a case row has no count.
  for (const group of groups.values())
    if (group.kind === 'BPMN') group.failed = failedOf(group.rows, triage)
  return [...groups.values()]
}

/** Sum of the known counts; null when no engine reported one. */
function runningSum(group: Group): number | null {
  const known = group.rows.flatMap((row) => (row.runningCount == null ? [] : [row.runningCount]))
  return known.length === 0 ? null : known.reduce((sum, count) => sum + count, 0)
}

function runningText(group: Group): string {
  const sum = runningSum(group)
  if (sum === null) return 'unknown'
  // A capped count and a missing count both make the sum a floor.
  const floor = group.rows.some((row) => row.countLowerBound === true || row.runningCount == null)
  return `${floor ? '≥ ' : ''}${String(sum)}`
}

function EngineLinks({ group }: { group: Group }) {
  const versionsBase = group.kind === 'CMMN' ? '/case-definitions' : '/definitions'
  const engines = [...new Set(group.rows.map((row) => row.engineId ?? ''))]
  return (
    <>
      {engines.map((engineId) => (
        <div key={engineId}>
          {group.rows
            .filter((row) => (row.engineId ?? '') === engineId)
            .map((row) => (
              <span key={row.definitionId}>
                <Link to={`/definitions/${engineId}/${encodeURIComponent(row.definitionId ?? '')}`}>
                  {engineId} v{String(row.version ?? '?')}
                </Link>
                {row.suspended === true && ' suspended'}
                {row.protectedDefinition === true && ' protected'}
                {' · '}
              </span>
            ))}
          <Link to={`${versionsBase}/${engineId}/${encodeURIComponent(group.key)}/versions`}>
            Migrate
          </Link>
        </div>
      ))}
    </>
  )
}

const COLUMNS: Column<Group>[] = [
  {
    id: 'key',
    header: 'Key',
    cell: (group) => <code>{group.key}</code>,
    sortValue: (group) => group.key,
  },
  {
    id: 'name',
    header: 'Name',
    cell: (group) => group.name ?? '—',
    sortValue: (group) => group.name,
  },
  { id: 'kind', header: 'Kind', cell: (group) => group.kind, sortValue: (group) => group.kind },
  { id: 'engines', header: 'Engines', cell: (group) => <EngineLinks group={group} /> },
  {
    id: 'running',
    header: 'Running',
    align: 'right',
    cell: (group) => runningText(group),
    sortValue: runningSum,
  },
  {
    id: 'failed',
    header: 'Failed',
    align: 'right',
    cell: ({ key, failed }) => {
      if (failed === null) return '—'
      if (failed.count === null) return 'unknown'
      const text = `${failed.floor ? '≥ ' : ''}${String(failed.count)}`
      if (failed.count === 0) return text
      return (
        <Link to={`/search?status=FAILED&definitionKey=${encodeURIComponent(key)}`}>{text}</Link>
      )
    },
    sortValue: (group) => group.failed?.count,
  },
  {
    id: 'oldest',
    header: 'Oldest failure',
    cell: ({ failed }) => {
      if (failed === null) return '—'
      if (failed.count === null) return 'unknown'
      return failed.oldest === null ? '—' : <Ts iso={failed.oldest} />
    },
    // Epoch milliseconds, so stamps with different offsets still sort by instant.
    sortValue: ({ failed }) => (failed?.oldest == null ? null : Date.parse(failed.oldest)),
  },
  {
    id: 'instances',
    header: 'Instances',
    // The search page filters process instances; a case definition has no such search.
    cell: (group) =>
      group.kind === 'BPMN' ? (
        <Link to={`/search?definitionKey=${encodeURIComponent(group.key)}`}>Instances</Link>
      ) : (
        '—'
      ),
  },
]

/**
 * The text field of one URL filter: what the user types, written to the URL once typing
 * pauses. A URL value the field did not write itself (a link, an edited address) resets it
 * (the `seen` pattern of DeploymentsPage).
 */
function useFilterDraft(value: string, write: (value: string) => void) {
  const [draft, setDraft] = useState(value)
  const debounced = useDebouncedValue(draft)
  const [seen, setSeen] = useState(value)
  if (value !== seen) {
    setSeen(value)
    if (value !== debounced.trim() && value !== draft.trim()) setDraft(value)
  }
  useEffect(() => {
    write(debounced.trim())
  }, [debounced, write])
  return [draft, setDraft] as const
}

export function DefinitionsPage() {
  const [filters, setFilters] = useUrlFilters({
    key: '',
    name: '',
    versions: '',
    // Filters the rows in the browser: GET /api/definitions has no kind parameter (#924).
    kind: '',
    // Most-failing key first. A value equal to the default is left out of the URL.
    sort: 'failed:desc',
  })
  const writeKey = useCallback(
    (key: string) => {
      setFilters({ key })
    },
    [setFilters],
  )
  const writeName = useCallback(
    (name: string) => {
      setFilters({ name })
    },
    [setFilters],
  )
  const [key, setKey] = useFilterDraft(filters.key, writeKey)
  const [name, setName] = useFilterDraft(filters.name, writeName)
  const latestOnly = filters.versions !== 'all'
  // An unknown kind in the URL means All.
  const kind = filters.kind === 'BPMN' || filters.kind === 'CMMN' ? filters.kind : ''
  const query = useQuery({
    queryKey: ['definitions', filters.key, filters.name, latestOnly],
    queryFn: async (): Promise<Catalog> => {
      const { data, error, response } = await api.GET('/api/definitions', {
        params: {
          query: {
            ...(filters.key !== '' ? { key: filters.key } : {}),
            ...(filters.name !== '' ? { name: filters.name } : {}),
            latestOnly,
          },
        },
      })
      if (data === undefined) throw new ApiError(response.status, error)
      return data
    },
    placeholderData: keepPreviousData,
  })
  const triage = useTriage()
  const page = query.data
  const failures = Object.entries(page?.perEngine ?? {}).filter(([, leg]) => leg.ok === false)
  return (
    <section className="list-page">
      <h1>Definitions</h1>
      <p className="muted">
        Deployed process and case definitions across the engines you can read, one row per key.
        Running counts are count-only.
      </p>
      <p className="muted">
        Failed = instances with a dead-letter job, for the versions shown. Oldest failure = creation
        time of the oldest such job.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          setFilters({ key: key.trim(), name: name.trim() })
        }}
      >
        <label>
          Key{' '}
          <input
            aria-label="Definition key"
            value={key}
            onChange={(event) => {
              setKey(event.target.value)
            }}
          />
        </label>
        <label>
          Name{' '}
          <input
            aria-label="Definition name"
            value={name}
            onChange={(event) => {
              setName(event.target.value)
            }}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={latestOnly}
            onChange={(event) => {
              setFilters({ versions: event.target.checked ? '' : 'all' })
            }}
          />{' '}
          Latest version only
        </label>
        <label>
          Kind{' '}
          <select
            value={kind}
            onChange={(event) => {
              setFilters({ kind: event.target.value })
            }}
          >
            <option value="">All</option>
            <option value="BPMN">BPMN</option>
            <option value="CMMN">CMMN</option>
          </select>
        </label>
        {/* Enter in a form with two text fields submits only through a submit button. */}
        <button type="submit">Apply</button>
      </form>
      {page?.countsBounded === true && (
        <p>Counts are a lower bound — a list or a count leg was capped or failed.</p>
      )}
      {failures.map(([id, leg]) => (
        <p key={id} role="status">
          {id}: {leg.error ?? 'unreachable'}
        </p>
      ))}
      <QueryState query={query} loading="Loading definitions…">
        {(data) => (
          <DataTable
            caption="Definitions"
            className="versions-table"
            columns={COLUMNS}
            rows={groupRows(
              (data.definitions ?? []).filter((row) => kind === '' || row.kind === kind),
              triage.data,
            )}
            rowKey={(group) => group.id}
            empty={
              kind === 'CMMN'
                ? 'No case definitions on the engines you can read.'
                : 'No definitions match.'
            }
            sort={parseSort(filters.sort)}
            onSortChange={(sort) => {
              setFilters({ sort: formatSort(sort) })
            }}
          />
        )}
      </QueryState>
    </section>
  )
}
