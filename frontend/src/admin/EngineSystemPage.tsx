import { useQuery } from '@tanstack/react-query'
import { useParams } from 'react-router'
import { ApiError } from '../api/client'
import { fetchSystemInfo } from '../api/queries'
import { DataTable, type Column } from '../components/DataTable'
import { QueryState } from '../components/QueryState'
import { EngineHealthPanel } from './EngineHealthPanel'

type SystemInfo = Awaited<ReturnType<typeof fetchSystemInfo>>
type TableCount = NonNullable<SystemInfo['tables']>[number]

const TABLE_COLUMNS: Column<TableCount>[] = [
  { id: 'name', header: 'Table', cell: (row) => row.name, sortValue: (row) => row.name },
  {
    id: 'count',
    header: 'Rows',
    align: 'right',
    // Plain digits, no thousands separator (#914).
    cell: (row) => (row.count == null ? '—' : String(row.count)),
    sortValue: (row) => row.count,
  },
]

/** 'tables-disabled' is a setting, not a failure: it has its own sentence (#914). */
function unavailable(info: SystemInfo): string[] {
  return (info.failures ?? []).filter((label) => label !== 'tables-disabled')
}

/** Why there are no table counts: what the engine answered first, then the caller's role. */
function noTablesReason(info: SystemInfo): string {
  const failures = info.failures ?? []
  if (failures.includes('tables-disabled')) {
    return 'Table counts are switched off on this engine (flowable.rest.table-management.enabled).'
  }
  if (failures.includes('tables')) return 'Table counts could not be read from this engine.'
  return 'No table counts to show. They need ADMIN on this engine.'
}

/** Health (#879), version, properties, table counts, and executor scrape status (#509 #510). */
export function EngineSystemPage() {
  const { id = '' } = useParams()
  const query = useQuery({
    queryKey: ['engine-system', id],
    queryFn: () => fetchSystemInfo(id),
    enabled: id.length > 0,
  })
  const json = query.data === undefined ? '' : JSON.stringify(query.data, null, 2)

  return (
    <section className="engine-system">
      <h1>System info {id}</h1>
      {id.length > 0 && <EngineHealthPanel engineId={id} />}
      <QueryState
        query={query}
        loading="Loading…"
        errorText={(error) =>
          // #740: the BFF's scoped 403 under read-scope enforcement (R-SAFE-17)
          error instanceof ApiError && error.status === 403
            ? `${id} is outside your access scope.`
            : error.message
        }
      >
        {(info) => (
          <>
            <p>Version: {info.version ?? 'unknown'}</p>
            <p>
              Executor internals: {info.executorInternals ?? 'not exposed by this engine'} (
              {info.metricsStatus})
            </p>
            {unavailable(info).length > 0 && <p>Unavailable: {unavailable(info).join(', ')}</p>}
            {(info.tables ?? []).length === 0 ? (
              <p>{noTablesReason(info)}</p>
            ) : (
              <DataTable
                caption="Table counts"
                columns={TABLE_COLUMNS}
                rows={info.tables ?? []}
                rowKey={(row) => row.name ?? ''}
                empty=""
              />
            )}
            <p>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(json)
                }}
              >
                Copy JSON
              </button>
              <button
                type="button"
                onClick={() => {
                  const blob = new Blob([json], { type: 'application/json' })
                  const url = URL.createObjectURL(blob)
                  const link = document.createElement('a')
                  link.href = url
                  link.download = `${id}-system.json`
                  link.click()
                  URL.revokeObjectURL(url)
                }}
              >
                Download JSON
              </button>
            </p>
          </>
        )}
      </QueryState>
    </section>
  )
}
