// Cross-engine job list (#515). Capped engines are a lower bound.
// On the list kit (P-31-jobs, #902): lane, age and sort live in the URL (useUrlFilters), a
// typed age reaches the request after 400 ms (useDebouncedValue) or at once on Enter, the
// states come from QueryState and the rows from DataTable.
// P-32b (#903): engine, due window and definition narrow the list through the URL keys
// engine, dueWithin and definition; the three system views are links that set them.
// #922: the Actions column reads a job's stack trace on a click (never per row up front)
// and shows it in a region under the table; JobRowActions adds Retry job (dead-letter lane)
// and Fire timer now (timer lane) per row, through the instance action door.
// #979: "With exception" and "Element id" go to the engine (URL keys exception, element). An
// engine that ignored a filter is named and its jobs are left out.
// #980: the list is read page by page across the engines, earliest due date first (the BFF's
// order; a header click sorts the jobs shown). Capped engines come from the last page read.
// #982: saved and team views of this page (stores of the search views, page "jobs").
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  type InfiniteData,
} from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { api, ApiError } from '../api/client'
import { fetchJobStacktrace } from '../api/queries'
import { useEngines } from '../api/useEngines'
import type { components } from '../api/schema'
import { DataTable, formatSort, parseSort, type Column } from '../components/DataTable'
import { QueryState } from '../components/QueryState'
import './JobStacktrace.css'
import { Ts } from '../lib/Ts'
import { JobsBulkRetry } from './JobsBulkRetry'
import { JobRowActions } from './JobRowActions'
import { useDebouncedValue } from '../lib/useDebouncedValue'
import { useUrlFilters } from '../lib/useUrlFilters'
import { SaveViewControl } from '../views/SaveViewControl'
import { TeamViewsGroup } from '../views/TeamViewsGroup'
import { UserViewChips } from '../views/UserViewChips'

type JobsPageDto = components['schemas']['JobsPage']
type Row = components['schemas']['JobRow']

const LANES = ['executable', 'timer', 'suspended', 'deadletter', 'history']
const TEXT_KEYS = ['older', 'element'] as const
type TextFilters = Record<(typeof TEXT_KEYS)[number], string>
const AGE_HINT = 'Enter whole minutes, for example 15.'

/** Whole minutes, or undefined for '' and for anything that is not a plain number. */
function minutes(text: string): number | undefined {
  const trimmed = text.trim()
  return /^\d{1,6}$/.test(trimmed) ? Number(trimmed) : undefined
}

function trimmed(text: TextFilters): TextFilters {
  return { older: text.older.trim(), element: text.element.trim() }
}

/** Epoch milliseconds, so stamps with different offsets still sort by instant. */
function epoch(iso: string | undefined): number | null {
  const ms = Date.parse(iso ?? '')
  return Number.isNaN(ms) ? null : ms
}

/** The value, or a dash when the engine sent none. */
function orDash(value: string | number | undefined) {
  return value == null || value === '' ? '—' : value
}

/** The filters as a query string, without the empty ones and the default lane. */
function searchOf(filters: Record<string, string>): string {
  return new URLSearchParams(
    Object.entries(filters).filter(
      ([key, value]) => value !== '' && !(key === 'lane' && value === 'executable'),
    ),
  ).toString()
}

/**
 * The pages as one: every job once, each engine's position from the last page it answered (its rows
 * stay when it drops out later), the rest as the last page says.
 */
function joined(data: InfiniteData<JobsPageDto>): JobsPageDto {
  const rows = new Map<string, Row>()
  for (const page of data.pages) for (const row of page.rows ?? []) rows.set(rowKey(row), row)
  const positions = new Map(
    data.pages.flatMap((page) => page.positions ?? []).map((p) => [p.engineId, p]),
  )
  return { ...data.pages.at(-1), rows: [...rows.values()], positions: [...positions.values()] }
}

const NOTHING: ReadonlySet<string> = new Set()

const VIEWS = [
  { label: 'Timers due in the next hour', to: '/jobs?lane=timer&dueWithin=60' },
  { label: 'Executable older than 15 min', to: '/jobs?lane=executable&older=15' },
  { label: 'Dead-letter', to: '/jobs?lane=deadletter' },
]

function rowKey(row: Row): string {
  return `${row.engineId ?? ''}-${row.jobId ?? ''}`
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
    id: 'definition',
    header: 'Definition',
    cell: (row) =>
      row.processDefinitionId != null && row.engineId != null ? (
        <Link to={`/definitions/${row.engineId}/${encodeURIComponent(row.processDefinitionId)}`}>
          {row.processDefinitionId}
        </Link>
      ) : (
        '—'
      ),
    sortValue: (row) => row.processDefinitionId,
  },
  { id: 'element', header: 'Element', cell: (row) => orDash(row.elementId) },
  {
    id: 'retries',
    header: 'Retries',
    cell: (row) => orDash(row.retries),
    sortValue: (row) => row.retries,
    align: 'right',
  },
  {
    id: 'due',
    header: 'Due',
    cell: (row) => (row.dueDate == null ? '—' : <Ts iso={row.dueDate} />),
    sortValue: (row) => epoch(row.dueDate),
  },
  {
    id: 'exception',
    header: 'Exception',
    // First line only; the full text is one hover away.
    cell: (row) =>
      row.exceptionMessage == null || row.exceptionMessage === '' ? (
        '—'
      ) : (
        <span title={row.exceptionMessage}>{row.exceptionMessage.split('\n')[0]}</span>
      ),
  },
  { id: 'lock', header: 'Lock owner', cell: (row) => orDash(row.lockOwner) },
  {
    id: 'created',
    header: 'Created',
    cell: (row) => (row.createTime == null ? '—' : <Ts iso={row.createTime} />),
    sortValue: (row) => epoch(row.createTime),
  },
]

/** The bulk action is per process instance, so a job without one cannot be ticked. */
function selectColumn(
  picked: ReadonlySet<string>,
  setPicked: (next: ReadonlySet<string>) => void,
  waiting: boolean,
): Column<Row> {
  return {
    id: 'select',
    header: 'Select',
    cell: (row) => {
      const key = rowKey(row)
      const caseJob = row.processInstanceId == null
      return (
        <input
          type="checkbox"
          aria-label={`Select job ${row.jobId ?? ''}`}
          title={caseJob ? 'this job belongs to no process instance (a case job)' : undefined}
          disabled={caseJob || waiting}
          checked={picked.has(key)}
          onChange={(event) => {
            const next = new Set(picked)
            if (event.target.checked) next.add(key)
            else next.delete(key)
            setPicked(next)
          }}
        />
      )
    },
  }
}

export function JobsPage() {
  const [filters, setFilters] = useUrlFilters({
    lane: 'executable',
    older: '',
    engine: '',
    dueWithin: '',
    definition: '',
    exception: '',
    element: '',
    sort: '',
  })
  const engines = useEngines()
  const [draft, setDraft] = useState<TextFilters>(filters)
  const debounced = useDebouncedValue(draft)
  // The URL changed. The page's own writes equal the trimmed draft or its debounced value;
  // anything else came from outside (a link, an edited address) and resets that field.
  const [seen, setSeen] = useState(filters)
  const [picked, setPicked] = useState<ReadonlySet<string>>(NOTHING)
  if (filters !== seen) {
    setSeen(filters)
    // Another sort is still the same list; any other change is not.
    if (
      Object.entries(filters).some(
        ([key, value]) => key !== 'sort' && value !== seen[key as keyof typeof seen],
      )
    ) {
      setPicked(NOTHING)
    }
    const outside = TEXT_KEYS.filter(
      (key) =>
        filters[key] !== seen[key] &&
        filters[key] !== debounced[key].trim() &&
        filters[key] !== draft[key].trim(),
    )
    if (outside.length > 0) {
      setDraft({ ...draft, ...Object.fromEntries(outside.map((key) => [key, filters[key]])) })
    }
  }
  useEffect(() => {
    setFilters(trimmed(debounced))
  }, [debounced, setFilters])
  const older = minutes(filters.older)
  const dueWithin = minutes(filters.dueWithin)
  const { lane, engine, definition, element } = filters
  const exception = filters.exception === 'true'
  const query = useInfiniteQuery({
    queryKey: ['jobs', lane, older, engine, dueWithin, definition, exception, element],
    initialPageParam: '',
    getNextPageParam: (last: JobsPageDto) => last.nextCursor,
    select: joined,
    queryFn: async ({ pageParam }): Promise<JobsPageDto> => {
      const { data, error, response } = await api.GET('/api/jobs', {
        params: {
          query: {
            lane,
            ...(older === undefined ? {} : { olderThanMinutes: older }),
            ...(engine === '' ? {} : { engineId: engine }),
            ...(dueWithin === undefined ? {} : { dueWithinMinutes: dueWithin }),
            ...(definition === '' ? {} : { definitionId: definition }),
            ...(exception ? { withException: true } : {}),
            ...(element === '' ? {} : { elementId: element }),
            ...(pageParam === '' ? {} : { cursor: pageParam }),
          },
        },
      })
      if (data === undefined) throw new ApiError(response.status, error)
      return data
    },
    placeholderData: keepPreviousData,
  })
  // The job whose stack trace is open, by row key. A row that left the list closes it.
  const [openJob, setOpenJob] = useState('')
  const traced = (query.data?.rows ?? []).find((row) => openJob !== '' && rowKey(row) === openJob)
  const trace = useQuery({
    queryKey: ['job-stacktrace', lane, openJob],
    queryFn: () =>
      fetchJobStacktrace(
        { engineId: traced?.engineId ?? '', instanceId: traced?.processInstanceId ?? '' },
        traced?.jobId ?? '',
        lane,
      ),
    enabled: traced !== undefined,
  })
  // While the answer for a changed filter is on its way, the rows are still the old lane's.
  const selectable =
    lane === 'deadletter' && !query.isPlaceholderData
      ? (query.data?.rows ?? []).filter((row) => row.processInstanceId != null)
      : []
  const selected = selectable.filter((row) => picked.has(rowKey(row)))
  const columns = useMemo<Column<Row>[]>(
    () => [
      ...(lane === 'deadletter' ? [selectColumn(picked, setPicked, query.isPlaceholderData)] : []),
      ...COLUMNS,
      {
        id: 'actions',
        header: 'Actions',
        cell: (row) => {
          // The read is per process instance, and without an exception there is no trace.
          const traceable =
            row.exceptionMessage != null &&
            row.exceptionMessage !== '' &&
            row.processInstanceId != null &&
            row.engineId != null
          // The lanes JobRowActions has a verb for; on the others it renders nothing.
          if (!traceable && lane !== 'deadletter' && lane !== 'timer') return '—'
          const key = rowKey(row)
          return (
            <>
              {traceable && (
                <button
                  type="button"
                  className="copy-btn"
                  aria-expanded={key === openJob}
                  onClick={() => {
                    setOpenJob(key === openJob ? '' : key)
                  }}
                >
                  Stack trace
                </button>
              )}{' '}
              <JobRowActions row={row} lane={lane} />
            </>
          )
        },
      },
    ],
    [openJob, lane, picked, query.isPlaceholderData],
  )
  const capped = query.data?.cappedEngines ?? []
  const filterIgnored = query.data?.filterIgnoredEngines ?? []
  const positions = query.data?.positions ?? []
  const read = positions.reduce((sum, position) => sum + (position.read ?? 0), 0)
  const total = positions.reduce((sum, position) => sum + (position.total ?? 0), 0)
  const shown = query.data?.rows?.length ?? 0
  const invalid = draft.older.trim() !== '' && minutes(draft.older) === undefined
  const engineIds = (engines.data ?? []).flatMap((dto) => (dto.id == null ? [] : [dto.id]))
  // Due window and definition have no field: they come from a view or a link. Name them.
  const narrowed = [
    definition !== '' && (
      <>
        of definition <code>{definition}</code>
      </>
    ),
    dueWithin !== undefined && `due within ${String(dueWithin)} min`,
  ].filter((part) => part !== false)
  const rest = searchOf({ ...filters, definition: '', dueWithin: '' })
  const showAll = rest === '' ? '/jobs' : `/jobs?${rest}`
  return (
    <section>
      <h1>Jobs</h1>
      <nav aria-label="Job views">
        {VIEWS.map((view, index) => (
          <span key={view.to}>
            {index > 0 && ' · '}
            <Link to={view.to}>{view.label}</Link>
          </span>
        ))}
      </nav>
      <TeamViewsGroup page="jobs" />
      <UserViewChips page="jobs" />
      <SaveViewControl search={searchOf(filters)} page="jobs" />
      <form
        onSubmit={(event) => {
          event.preventDefault()
          setFilters(trimmed(draft))
        }}
      >
        <label>
          Lane{' '}
          <select
            aria-label="Lane"
            value={lane}
            onChange={(event) => {
              setFilters({ lane: event.target.value })
            }}
          >
            {LANES.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>{' '}
        <label>
          Engine{' '}
          <select
            aria-label="Engine"
            value={engine}
            onChange={(event) => {
              setFilters({ engine: event.target.value })
            }}
          >
            <option value="">All engines</option>
            {engine !== '' && !engineIds.includes(engine) && (
              <option value={engine}>{engine}</option>
            )}
            {engineIds.map((id) => (
              <option key={id} value={id}>
                {id}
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
            value={draft.older}
            onChange={(event) => {
              setDraft({ ...draft, older: event.target.value })
            }}
          />
        </label>
        {invalid && (
          <span id="jobs-age-hint" className="muted">
            {' '}
            {AGE_HINT}
          </span>
        )}{' '}
        <label>
          Element id{' '}
          <input
            value={draft.element}
            onChange={(event) => {
              setDraft({ ...draft, element: event.target.value })
            }}
          />
        </label>{' '}
        <label>
          <input
            type="checkbox"
            checked={exception}
            onChange={(event) => {
              setFilters({ exception: event.target.checked ? 'true' : '' })
            }}
          />{' '}
          With exception
        </label>{' '}
        {/* Two text fields: browsers submit on Enter only when the form has a submit button. */}
        <button type="submit">Apply filters</button>
      </form>
      {narrowed.length > 0 && (
        <p>
          Only jobs {narrowed[0]}
          {narrowed.length > 1 && <>, {narrowed[1]}</>}. <Link to={showAll}>Show all</Link>
        </p>
      )}
      {capped.length > 0 && (
        <p role="status">Lower bound. Capped or unread engines: {capped.join(', ')}</p>
      )}
      {filterIgnored.length > 0 && (
        <p role="status">
          Not in this list: {filterIgnored.join(', ')}. These engines cannot apply a filter you set,
          so their jobs are left out.
        </p>
      )}
      {selectable.length > 0 && selected.length < selectable.length && (
        <p>
          <button
            type="button"
            onClick={() => {
              setPicked(new Set(selectable.map(rowKey)))
            }}
          >
            Select all shown jobs
          </button>
        </p>
      )}
      {selected.length > 0 && (
        <JobsBulkRetry
          jobs={selected}
          onClear={() => {
            setPicked(NOTHING)
          }}
        />
      )}
      <QueryState query={query} loading="Loading jobs…">
        {(data) => (
          <DataTable
            caption="Jobs"
            className="versions-table"
            columns={columns}
            rows={data.rows ?? []}
            rowKey={rowKey}
            empty="No jobs in this lane match."
            sort={parseSort(filters.sort)}
            onSortChange={(sort) => {
              setFilters({ sort: formatSort(sort) })
            }}
          />
        )}
      </QueryState>
      {positions.length > 0 && (
        <p className="muted">
          {older === undefined
            ? `Showing ${String(shown)} of ${String(total)} jobs.`
            : `Checked ${String(read)} of ${String(total)} jobs, ${String(shown)} of them match the age filter.`}{' '}
          {query.hasNextPage && (
            <button
              type="button"
              disabled={query.isFetching}
              onClick={() => {
                void query.fetchNextPage()
              }}
            >
              {query.isFetchingNextPage ? 'Loading more jobs…' : 'Load more jobs'}
            </button>
          )}
        </p>
      )}
      {traced !== undefined && (
        <section aria-label={`Stack trace of job ${traced.jobId ?? ''}`}>
          <h2>
            Stack trace of job {traced.jobId}{' '}
            <button
              type="button"
              className="copy-btn"
              onClick={() => {
                setOpenJob('')
              }}
            >
              Close
            </button>
          </h2>
          {trace.isError ? (
            <div className="error-banner" role="alert">
              No stack trace: {trace.error.message}
            </div>
          ) : trace.data === undefined ? (
            <p role="status">Fetching stack trace…</p>
          ) : (
            // Focusable: the text scrolls inside the box.
            <pre className="job-stacktrace" tabIndex={0}>
              {trace.data}
            </pre>
          )}
        </section>
      )}
    </section>
  )
}
