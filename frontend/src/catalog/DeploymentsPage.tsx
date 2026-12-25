// Deployment browser (#483 S4). Delete lives on the detail page. Upload stays out (#505).
// The proof page of the list kit (P-30d, #868): filter and sort live in the URL
// (useUrlFilters), typing reaches the request after 400 ms (useDebouncedValue) or at once
// on Enter, the states come from QueryState and the rows from DataTable.
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { api, ApiError } from '../api/client'
import type { components } from '../api/schema'
import { DataTable, formatSort, parseSort, type Column } from '../components/DataTable'
import { QueryState } from '../components/QueryState'
import { Ts } from '../lib/Ts'
import { useDebouncedValue } from '../lib/useDebouncedValue'
import { useUrlFilters } from '../lib/useUrlFilters'

type Page = components['schemas']['DeploymentCatalogResponse']
type Row = components['schemas']['CatalogDeployment']

const COLUMNS: Column<Row>[] = [
  { id: 'name', header: 'Name', cell: (row) => row.name ?? '—', sortValue: (row) => row.name },
  { id: 'engine', header: 'Engine', cell: (row) => row.engineId, sortValue: (row) => row.engineId },
  {
    id: 'deployed',
    header: 'Deployed',
    cell: (row) => (row.deploymentTime == null ? '—' : <Ts iso={row.deploymentTime} />),
    // Epoch milliseconds, so stamps with different offsets still sort by instant.
    sortValue: (row) => {
      const ms = Date.parse(row.deploymentTime ?? '')
      return Number.isNaN(ms) ? null : ms
    },
  },
  {
    id: 'id',
    header: 'Id',
    cell: (row) => (
      <Link to={`/deployments/${row.engineId ?? ''}/${encodeURIComponent(row.deploymentId ?? '')}`}>
        {row.deploymentId}
      </Link>
    ),
    sortValue: (row) => row.deploymentId,
  },
]

export function DeploymentsPage() {
  const [filters, setFilters] = useUrlFilters({ name: '', sort: '' })
  const [draft, setDraft] = useState(filters.name)
  const debounced = useDebouncedValue(draft)
  // The URL changed. The page's own writes equal the trimmed draft or its debounced value;
  // anything else came from outside (a link, an edited address) and resets the field.
  const [seen, setSeen] = useState(filters.name)
  if (filters.name !== seen) {
    setSeen(filters.name)
    if (filters.name !== debounced.trim() && filters.name !== draft.trim()) setDraft(filters.name)
  }
  useEffect(() => {
    setFilters({ name: debounced.trim() })
  }, [debounced, setFilters])
  const query = useQuery({
    queryKey: ['deployments', filters.name],
    queryFn: async (): Promise<Page> => {
      const { data, error, response } = await api.GET('/api/deployments', {
        params: { query: filters.name === '' ? {} : { name: filters.name } },
      })
      if (data === undefined) throw new ApiError(response.status, error)
      return data
    },
    placeholderData: keepPreviousData,
  })
  const failures = Object.entries(query.data?.perEngine ?? {}).filter(([, leg]) => leg.ok === false)
  return (
    <section>
      <h1>Deployments</h1>
      <p className="muted">What is deployed where. Uploading a new deployment is not offered.</p>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          setFilters({ name: draft.trim() })
        }}
      >
        <label>
          Name{' '}
          <input
            aria-label="Deployment name"
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value)
            }}
          />
        </label>
      </form>
      {failures.map(([id, leg]) => (
        <p key={id} role="status">
          {id}: {leg.error ?? 'unreachable'}
        </p>
      ))}
      <QueryState query={query} loading="Loading deployments…">
        {(data) => (
          <DataTable
            caption="Deployments"
            className="versions-table"
            columns={COLUMNS}
            rows={data.deployments ?? []}
            rowKey={(row) => `${row.engineId ?? ''}-${row.deploymentId ?? ''}`}
            empty="No deployments match."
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
