// Cases entry point (P-36, #905): the door to CMMN. Lists the case definitions of the engines
// that offer CMMN (capabilities.scopeType), from the definition catalog. The running count counts
// one version, so its link opens the case list (#991) narrowed to that version.
// On the list kit (QueryState, DataTable, sort in the URL).
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { api, ApiError } from '../api/client'
import type { components } from '../api/schema'
import { useEngines } from '../api/useEngines'
import { DataTable, formatSort, parseSort, type Column } from '../components/DataTable'
import { QueryState } from '../components/QueryState'
import { useUrlFilters } from '../lib/useUrlFilters'
import './CasesPage.css'

type Catalog = components['schemas']['DefinitionCatalogResponse']
type Row = components['schemas']['CatalogDefinition']

function runningText(row: Row): string {
  if (row.runningCount == null) return 'unknown'
  return `${row.countLowerBound === true ? '≥ ' : ''}${String(row.runningCount)}`
}

/** The list of the cases a running count counts. */
function casesOf(row: Row): string {
  const query = new URLSearchParams({
    engine: row.engineId ?? '',
    key: row.key ?? '',
    definition: row.definitionId ?? '',
  })
  return `/cases/instances?${query.toString()}`
}

const COLUMNS: Column<Row>[] = [
  { id: 'key', header: 'Key', cell: (row) => <code>{row.key}</code>, sortValue: (row) => row.key },
  {
    id: 'version',
    header: 'Version',
    cell: (row) => `v${String(row.version ?? '?')}`,
    sortValue: (row) => row.version,
  },
  { id: 'engine', header: 'Engine', cell: (row) => row.engineId, sortValue: (row) => row.engineId },
  { id: 'name', header: 'Name', cell: (row) => row.name ?? '—', sortValue: (row) => row.name },
  {
    id: 'running',
    header: 'Running',
    cell: (row) => (
      <Link
        to={casesOf(row)}
        aria-label={`Running cases of ${row.key ?? row.definitionId ?? ''}: ${runningText(row)}`}
      >
        {runningText(row)}
      </Link>
    ),
    sortValue: (row) => row.runningCount,
    align: 'right',
  },
  {
    id: 'links',
    header: 'Links',
    cell: (row) => (
      <>
        <Link
          to={`/definitions/${row.engineId ?? ''}/${encodeURIComponent(row.definitionId ?? '')}`}
        >
          Open
        </Link>
        {row.key != null && (
          <>
            {' · '}
            <Link
              to={`/case-definitions/${row.engineId ?? ''}/${encodeURIComponent(row.key)}/versions`}
            >
              Versions
            </Link>
          </>
        )}
      </>
    ),
  },
]

export function CasesPage() {
  const [filters, setFilters] = useUrlFilters({ sort: '' })
  const engines = useEngines()
  const withCmmn = (engines.data ?? []).filter((dto) => dto.capabilities?.scopeType === true)
  const without = (engines.data ?? []).filter((dto) => dto.capabilities?.scopeType !== true)
  const query = useQuery({
    queryKey: ['case-definitions'],
    enabled: withCmmn.length > 0,
    queryFn: async (): Promise<Catalog> => {
      const { data, error, response } = await api.GET('/api/definitions', {
        params: { query: { latestOnly: true } },
      })
      if (data === undefined) throw new ApiError(response.status, error)
      return data
    },
  })
  const failures = Object.entries(query.data?.perEngine ?? {}).filter(([, leg]) => leg.ok === false)
  return (
    <section>
      <h1>Cases</h1>
      <p className="muted">
        This page lists case definitions. A running count opens the list of those cases. If you know
        the id of a case, paste its id into the ID box in the header.
      </p>
      <p>
        <Link className="cases-link" to="/cases/instances">
          All case instances
        </Link>
      </p>
      <p className="muted">
        <Link className="cases-link" to="/definitions?kind=CMMN">
          Case definitions on the Definitions page
        </Link>
        : one row per key, with a link per engine.
      </p>
      {engines.data !== undefined && withCmmn.length === 0 ? (
        <p>None of the engines you can read offers CMMN cases.</p>
      ) : (
        <>
          {without.map((dto) => (
            <p key={dto.id} className="muted">
              {dto.id}: CMMN cases are not available on this engine.
            </p>
          ))}
          {query.data?.countsBounded === true && (
            <p>Counts are a lower bound — a list or a count leg was capped or failed.</p>
          )}
          {failures.map(([id, leg]) => (
            <p key={id} role="status">
              {id}: {leg.error ?? 'unreachable'}
            </p>
          ))}
          <QueryState query={query} loading="Loading case definitions…">
            {(data) => (
              <DataTable
                caption="Case definitions"
                className="versions-table"
                columns={COLUMNS}
                rows={(data.definitions ?? []).filter((row) => row.kind === 'CMMN')}
                rowKey={(row) => `${row.engineId ?? ''}-${row.definitionId ?? ''}`}
                empty="No case definitions are deployed."
                sort={parseSort(filters.sort)}
                onSortChange={(sort) => {
                  setFilters({ sort: formatSort(sort) })
                }}
              />
            )}
          </QueryState>
        </>
      )}
    </section>
  )
}
