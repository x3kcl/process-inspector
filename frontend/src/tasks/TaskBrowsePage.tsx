// Open-task browse on the list kit (P-31-task, #906): the five filters and the sort live in
// the URL (useUrlFilters), typing reaches the request after 400 ms (useDebouncedValue) or at
// once on Enter, the states come from QueryState and the rows from DataTable.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { api, ApiError } from '../api/client'
import { submitBulk } from '../api/bulk'
import type { components } from '../api/schema'
import { DataTable, formatSort, parseSort, type Column } from '../components/DataTable'
import { QueryState } from '../components/QueryState'
import { useToast } from '../components/toast'
import { problemBanner } from '../actions/problem'
import { ActionError } from '../api/actions'
import { Ts } from '../lib/Ts'
import { useDebouncedValue } from '../lib/useDebouncedValue'
import { useUrlFilters } from '../lib/useUrlFilters'
import { TaskCandidatesToggle } from './TaskCandidates'

type TaskBrowsePageDto = components['schemas']['TaskBrowsePage']
type TaskRow = components['schemas']['TaskRow']

const TEXT_KEYS = ['definitionKey', 'assignee', 'candidateGroup'] as const
type TextFilters = Record<(typeof TEXT_KEYS)[number], string>
const NO_TEXT: TextFilters = { definitionKey: '', assignee: '', candidateGroup: '' }

function trimmed(text: TextFilters): TextFilters {
  return {
    definitionKey: text.definitionKey.trim(),
    assignee: text.assignee.trim(),
    candidateGroup: text.candidateGroup.trim(),
  }
}

const rowKey = (row: TaskRow) => `${row.engineId ?? ''}:${row.taskId ?? ''}`

/** Open-task browse. Person search at /tasks stays. Bulk reassign cap is 200. */
export function TaskBrowsePage() {
  const [filters, setFilters] = useUrlFilters({
    ...NO_TEXT,
    unassigned: '',
    overdue: '',
    sort: '',
  })
  const [draft, setDraft] = useState<TextFilters>(filters)
  const debounced = useDebouncedValue(draft)
  // The URL changed. The page's own writes equal the trimmed draft or its debounced value;
  // anything else came from outside (a link, an edited address) and resets that field.
  const [seen, setSeen] = useState(filters)
  if (filters !== seen) {
    setSeen(filters)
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
  const { definitionKey, assignee: assigneeFilter, candidateGroup } = filters
  const unassigned = filters.unassigned === 'true'
  const overdue = filters.overdue === 'true'
  const [picked, setPicked] = useState<Record<string, TaskRow>>({})
  const [newAssignee, setNewAssignee] = useState('')
  const [reason, setReason] = useState('')
  const toast = useToast()
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: ['task-browse', definitionKey, assigneeFilter, candidateGroup, unassigned, overdue],
    queryFn: async (): Promise<TaskBrowsePageDto> => {
      const { data, error, response } = await api.GET('/api/tasks/browse', {
        params: {
          query: {
            processDefinitionKey: definitionKey || undefined,
            assignee: assigneeFilter || undefined,
            candidateGroup: candidateGroup || undefined,
            unassigned,
            overdue,
          },
        },
      })
      if (data === undefined) throw new ApiError(response.status, error)
      return data
    },
    placeholderData: keepPreviousData,
  })
  const bulk = useMutation({
    mutationFn: submitBulk,
    onSuccess: (job) => {
      setPicked({})
      toast({ kind: 'success', text: `Bulk ${job.id ?? ''} queued.` })
      void queryClient.invalidateQueries({ queryKey: ['task-browse'] })
    },
  })
  // Named from the fields, so the line agrees with what the user sees while a typed filter
  // is still waiting out the debounce.
  const typed = trimmed(draft)
  const activeFilters = [
    typed.definitionKey && `definition key "${typed.definitionKey}"`,
    typed.assignee && `assignee "${typed.assignee}"`,
    typed.candidateGroup && `candidate group "${typed.candidateGroup}"`,
    unassigned && 'unassigned',
    overdue && 'overdue',
  ].filter((entry): entry is string => Boolean(entry))
  const clearFilters = () => {
    setDraft(NO_TEXT)
    setFilters({ ...NO_TEXT, unassigned: '', overdue: '' })
  }
  // Only ticked tasks that are in the current rows count and are sent (#907): a task a
  // filter or a refetch took off the list is never part of a bulk action.
  const selected = (query.data?.rows ?? []).filter((row) => rowKey(row) in picked)
  const reasonOk = reason.trim().length >= 10
  const canReassign =
    selected.length > 0 && selected.length <= 200 && reasonOk && newAssignee.trim() !== ''
  const canUnassign = selected.length > 0 && selected.length <= 200 && reasonOk

  const toggle = (row: TaskRow) => {
    const key = rowKey(row)
    setPicked((current) => {
      if (key in current) {
        return Object.fromEntries(Object.entries(current).filter(([entry]) => entry !== key))
      }
      return { ...current, [key]: row }
    })
  }

  const submit = (verb: 'reassign-task' | 'unassign-task') => {
    bulk.mutate({
      verb,
      reason: reason.trim(),
      ...(verb === 'reassign-task' ? { assignee: newAssignee.trim() } : {}),
      items: selected.map((row) => ({
        engineId: row.engineId ?? '',
        instanceId: row.processInstanceId || row.taskId || '',
        jobId: row.taskId ?? '',
      })),
    })
  }

  const columns: Column<TaskRow>[] = [
    {
      id: 'select',
      header: 'Select',
      cell: (row) => (
        <input
          type="checkbox"
          checked={rowKey(row) in picked}
          aria-label={`Select ${row.taskId ?? ''}`}
          onChange={() => {
            toggle(row)
          }}
        />
      ),
    },
    {
      id: 'engine',
      header: 'Engine',
      cell: (row) => row.engineId,
      sortValue: (row) => row.engineId,
    },
    {
      id: 'task',
      header: 'Task',
      cell: (row) =>
        row.processInstanceId ? (
          <Link
            to={`/inspect/${row.engineId ?? ''}/${encodeURIComponent(row.processInstanceId)}?tab=tasks`}
          >
            {row.name}
          </Link>
        ) : (
          row.name
        ),
      sortValue: (row) => row.name,
    },
    {
      id: 'taskId',
      header: 'Task id',
      cell: (row) => <code>{row.taskId}</code>,
      sortValue: (row) => row.taskId,
    },
    {
      id: 'assignee',
      header: 'Assignee',
      cell: (row) =>
        row.assignee ?? (
          <>
            (unassigned){' '}
            <TaskCandidatesToggle
              engineId={row.engineId ?? ''}
              taskId={row.taskId ?? ''}
              taskName={row.name}
              scope={['task-browse']}
            />
          </>
        ),
      sortValue: (row) => row.assignee,
    },
    {
      id: 'due',
      header: 'Due',
      cell: (row) => <Ts iso={row.dueDate} />,
      // Epoch milliseconds, so stamps with different offsets still sort by instant.
      sortValue: (row) => {
        const ms = Date.parse(row.dueDate ?? '')
        return Number.isNaN(ms) ? null : ms
      },
    },
  ]

  return (
    <section>
      <h1>Task browser</h1>
      <p>Open tasks across engines. Find-by-person stays on Find tasks.</p>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          setFilters(trimmed(draft))
        }}
      >
        <label>
          Definition key{' '}
          <input
            value={draft.definitionKey}
            onChange={(event) => {
              setDraft({ ...draft, definitionKey: event.target.value })
            }}
          />
        </label>
        <label>
          Assignee{' '}
          <input
            value={draft.assignee}
            onChange={(event) => {
              setDraft({ ...draft, assignee: event.target.value })
            }}
          />
        </label>
        <label>
          Candidate group{' '}
          <input
            value={draft.candidateGroup}
            onChange={(event) => {
              setDraft({ ...draft, candidateGroup: event.target.value })
            }}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={unassigned}
            onChange={(event) => {
              setFilters({ unassigned: event.target.checked ? 'true' : '' })
            }}
          />{' '}
          Unassigned
        </label>
        <label>
          <input
            type="checkbox"
            checked={overdue}
            onChange={(event) => {
              setFilters({ overdue: event.target.checked ? 'true' : '' })
            }}
          />{' '}
          Overdue
        </label>
        {/* Three text fields: browsers submit on Enter only when the form has a submit button. */}
        <button type="submit">Apply filters</button>
      </form>
      {(query.data?.cappedEngines ?? []).length > 0 && (
        <p>Lower bound. Capped or unread engines: {(query.data?.cappedEngines ?? []).join(', ')}</p>
      )}
      <QueryState
        query={query}
        loading="Loading tasks…"
        isEmpty={(data) => (data.rows ?? []).length === 0}
        empty={
          <>
            No open tasks match
            {activeFilters.length > 0
              ? ` the active filters: ${activeFilters.join(', ')}.`
              : '.'}{' '}
            {activeFilters.length > 0 && (
              <button type="button" onClick={clearFilters}>
                Clear filters
              </button>
            )}
          </>
        }
      >
        {(data) => (
          <DataTable
            caption="Open tasks"
            columns={columns}
            rows={data.rows ?? []}
            rowKey={rowKey}
            empty="No open tasks match."
            sort={parseSort(filters.sort)}
            onSortChange={(sort) => {
              setFilters({ sort: formatSort(sort) })
            }}
          />
        )}
      </QueryState>
      <p>{selected.length} selected (cap 200).</p>
      <label>
        New assignee{' '}
        <input
          value={newAssignee}
          onChange={(event) => {
            setNewAssignee(event.target.value)
          }}
        />
      </label>
      <label>
        Reason{' '}
        <input
          value={reason}
          onChange={(event) => {
            setReason(event.target.value)
          }}
        />
      </label>
      <button
        type="button"
        disabled={!canReassign || bulk.isPending}
        onClick={() => {
          submit('reassign-task')
        }}
      >
        Reassign selected
      </button>
      <button
        type="button"
        disabled={!canUnassign || bulk.isPending}
        onClick={() => {
          submit('unassign-task')
        }}
      >
        Return selected to team
      </button>
      {bulk.isError && (
        <p role="alert">
          {bulk.error instanceof ActionError
            ? problemBanner(bulk.error.problem)
            : bulk.error.message}
        </p>
      )}
    </section>
  )
}
