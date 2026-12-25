// Cross-engine job list (#515). Capped engines are a lower bound.
// On the list kit (P-31-jobs, #902): lane, age and sort live in the URL (useUrlFilters), a
// typed age reaches the request after 400 ms (useDebouncedValue) or at once on Enter, the
// states come from QueryState and the rows from DataTable.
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

type JobsPageDto = components['schemas']['JobsPage']
type Row = components['schemas']['JobRow']

const LANES = ['executable', 'timer', 'suspended', 'deadletter', 'history']
const AGE_HINT = 'Enter whole minutes, for example 15.'

/** Whole minutes, or undefined for '' and for anything that is not a plain number. */
function minutes(text: string): number | undefined {
  const trimmed = text.trim()
  return /^\d{1,6}$/.test(trimmed) ? Number(trimmed) : undefined
}

/** Epoch milliseconds, so stamps with different offsets still sort by instant. */
function epoch(iso: string | undefined): number | null {
  const ms = Date.parse(iso ?? '')
  return Number.isNaN(ms) ? null : ms
}

const COLUMNS: Column<Row>[] = [
  { id: 'engine', header: 'Engine', cell: (row) => row.engineId, sortValue: (row) => row.engineId },
  { id: 'job', header: 'Job', cell: (row) => <code>{row.jobId}</code> },
  {
    id: 'instance',
    header: 'Instance',
    cell: (row) =>
      row.processInstanceId != null && row.engineId != null ? (
        <Link to={`/inspect/${row.engineId}/${encodeURIComponent(row.processInstanceId)}`}>
          {row.processInstanceId}
        </Link>
      ) : (
        '—'
      ),
  },
  {
    id: 'created',
    header: 'Created',
    cell: (row) => (row.createTime == null ? '—' : <Ts iso={row.createTime} />),
    sortValue: (row) => epoch(row.createTime),
  },
]

export function JobsPage() {
  const [filters, setFilters] = useUrlFilters({ lane: 'executable', older: '', sort: '' })
  const [draft, setDraft] = useState(filters.older)
  const debounced = useDebouncedValue(draft)
  // The URL changed. The page's own writes equal the trimmed draft or its debounced value;
  // anything else came from outside (a link, an edited address) and resets the field.
  const [seen, setSeen] = useState(filters.older)
  if (filters.older !== seen) {
    setSeen(filters.older)
    if (filters.older !== debounced.trim() && filters.older !== draft.trim()) {
      setDraft(filters.older)
    }
  }
  useEffect(() => {
    setFilters({ older: debounced.trim() })
  }, [debounced, setFilters])
  const older = minutes(filters.older)
  const query = useQuery({
    queryKey: ['jobs', filters.lane, older],
    queryFn: async (): Promise<JobsPageDto> => {
      const { data, error, response } = await api.GET('/api/jobs', {
        params: {
          query: {
            lane: filters.lane,
            ...(older === undefined ? {} : { olderThanMinutes: older }),
          },
        },
      })
      if (data === undefined) throw new ApiError(response.status, error)
      return data
    },
    placeholderData: keepPreviousData,
  })
  const capped = query.data?.cappedEngines ?? []
  const invalid = draft.trim() !== '' && minutes(draft) === undefined
  return (
    <section>
      <h1>Jobs</h1>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          setFilters({ older: draft.trim() })
        }}
      >
        <label>
          Lane{' '}
          <select
            aria-label="Lane"
            value={filters.lane}
            onChange={(event) => {
              setFilters({ lane: event.target.value })
            }}
          >
            {LANES.map((lane) => (
              <option key={lane} value={lane}>
                {lane}
              </option>
            ))}
          </select>
        </label>{' '}
        <label>
          Older than minutes{' '}
          <input
            aria-label="Older than minutes"
            aria-invalid={invalid}
            aria-describedby={invalid ? 'jobs-age-hint' : undefined}
            inputMode="numeric"
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value)
            }}
          />
        </label>
        {invalid && (
          <span id="jobs-age-hint" className="muted">
            {' '}
            {AGE_HINT}
          </span>
        )}
      </form>
      {capped.length > 0 && (
        <p role="status">Lower bound. Capped or unread engines: {capped.join(', ')}</p>
      )}
      <QueryState query={query} loading="Loading jobs…">
        {(data) => (
          <DataTable
            caption="Jobs"
            className="versions-table"
            columns={COLUMNS}
            rows={data.rows ?? []}
            rowKey={(row) => `${row.engineId ?? ''}-${row.jobId ?? ''}`}
            empty="No jobs in this lane match."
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
