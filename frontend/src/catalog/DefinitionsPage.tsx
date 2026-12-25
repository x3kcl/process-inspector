// Cross-engine definition catalog (#483). VIEWER read. Counts are floors when the
// response says so. On the list kit (P-31-defs, #910): key, name, latest-only and sort live
// in the URL (useUrlFilters), typing reaches the request after 400 ms or at once on Enter,
// and the engines' rows of one definition key and kind are shown as ONE table row.
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { api, ApiError } from '../api/client'
import type { components } from '../api/schema'
import { DataTable, formatSort, parseSort, type Column } from '../components/DataTable'
import { QueryState } from '../components/QueryState'
import { useDebouncedValue } from '../lib/useDebouncedValue'
import { useUrlFilters } from '../lib/useUrlFilters'
import './catalog.css'

type Catalog = components['schemas']['DefinitionCatalogResponse']
type Row = components['schemas']['CatalogDefinition']

/** Every engine's versions of one definition key and kind. */
interface Group {
  id: string
  kind: Row['kind']
  key: string
  name: string | undefined
  rows: Row[]
}

function groupRows(rows: Row[]): Group[] {
  const groups = new Map<string, Group>()
  for (const row of rows) {
    const id = `${row.kind ?? ''}/${row.key ?? ''}`
    let group = groups.get(id)
    if (group === undefined) {
      group = { id, kind: row.kind, key: row.key ?? '', name: undefined, rows: [] }
      groups.set(id, group)
    }
    group.name ??= row.name ?? undefined
    group.rows.push(row)
  }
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
  const [filters, setFilters] = useUrlFilters({ key: '', name: '', versions: '', sort: '' })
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
  const page = query.data
  const failures = Object.entries(page?.perEngine ?? {}).filter(([, leg]) => leg.ok === false)
  return (
    <section className="list-page">
      <h1>Definitions</h1>
      <p className="muted">
        Deployed process and case definitions across the engines you can read, one row per key.
        Running counts are count-only.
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
            rows={groupRows(data.definitions ?? [])}
            rowKey={(group) => group.id}
            empty="No definitions match."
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
