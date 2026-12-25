// @vitest-environment jsdom
// P-31-task (#906): the task browser on the list kit (DataTable, QueryState, useUrlFilters,
// useDebouncedValue, Ts). The five filters and the sort live in the URL, typing is debounced,
// the states are the shared ones, and the bulk rail sends what it sent before. Fake timers
// throughout, so steps advance the clock inside act() instead of using waitFor.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TaskBrowsePage } from './TaskBrowsePage'

type Init = { params?: { query?: Record<string, unknown> } } | undefined
const get = vi.fn<(path: string, init?: Init) => Promise<unknown>>()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: { GET: (path: string, init?: Init) => get(path, init) },
  }
})
const submitBulk = vi.fn<(body: unknown) => Promise<unknown>>()
vi.mock('../api/bulk', () => ({ submitBulk: (body: unknown) => submitBulk(body) }))
vi.mock('../components/toast', () => ({ useToast: () => vi.fn() }))

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  get.mockReset()
  submitBulk.mockReset()
})

const ROWS = [
  {
    engineId: 'engine-a',
    taskId: 't1',
    name: 'Approve order',
    assignee: 'kermit',
    processInstanceId: 'pi-1',
    dueDate: '2026-01-02T04:04:05+01:00',
  },
  { engineId: 'engine-b', taskId: 't2', name: 'Check stock', processInstanceId: 'pi-2' },
  {
    engineId: 'engine-a',
    taskId: 't3',
    name: 'Bill customer',
    assignee: 'gonzo',
    dueDate: '2025-12-31T23:00:00Z',
  },
]

function ok(rows: unknown[], cappedEngines: string[] = []) {
  return { data: { rows, cappedEngines }, error: undefined, response: { status: 200 } }
}

let search = ''
function LocationProbe() {
  search = useLocation().search
  return null
}

/** Lets promises settle and moves the fake clock by `ms`. */
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

async function open(url: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <TaskBrowsePage />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await advance(0)
}

function queries(): unknown[] {
  return get.mock.calls.map(([, init]) => init?.params?.query)
}

function field(label: string): HTMLInputElement {
  return screen.getByLabelText(label)
}

/** Enter in a filter field: the browser submits the form around it. */
function submit() {
  fireEvent.submit(field('Definition key').closest('form') as HTMLFormElement)
}

/** The task ids in body order (the checkbox of each row is named after its task). */
function taskIds(): string[] {
  return screen
    .getAllByRole('checkbox', { name: /^Select / })
    .map((box) => (box.getAttribute('aria-label') ?? '').replace('Select ', ''))
}

describe('TaskBrowsePage on the list kit', () => {
  it('reads the filters from the URL and asks once with them', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/task-browser?assignee=kermit&overdue=true')
    expect(field('Assignee').value).toBe('kermit')
    expect(field('Overdue').checked).toBe(true)
    expect(field('Unassigned').checked).toBe(false)
    expect(get).toHaveBeenCalledTimes(1)
    expect(get.mock.calls[0][0]).toBe('/api/tasks/browse')
    expect(queries()).toEqual([
      {
        processDefinitionKey: undefined,
        assignee: 'kermit',
        candidateGroup: undefined,
        unassigned: false,
        overdue: true,
      },
    ])
  })

  it('writes a ticked checkbox to the URL at once and removes it when unticked', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/task-browser')
    fireEvent.click(field('Unassigned'))
    await advance(0)
    expect(search).toBe('?unassigned=true')
    expect(field('Unassigned').checked).toBe(true)
    expect(queries()).toHaveLength(2)
    expect(queries()[1]).toMatchObject({ unassigned: true, overdue: false })
    fireEvent.click(field('Unassigned'))
    await advance(0)
    expect(search).toBe('')
    expect(field('Unassigned').checked).toBe(false)
  })

  it('waits 400 ms after the last keystroke, then asks once and writes the URL', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/task-browser')
    for (const value of ['o', 'or', 'ord']) {
      fireEvent.change(field('Definition key'), { target: { value } })
    }
    await advance(399)
    expect(get).toHaveBeenCalledTimes(1)
    expect(search).toBe('')
    await advance(1)
    expect(get).toHaveBeenCalledTimes(2)
    expect(queries()[1]).toMatchObject({ processDefinitionKey: 'ord' })
    expect(search).toBe('?definitionKey=ord')
    expect(field('Definition key').value).toBe('ord')
  })

  it('asks at once on Enter with all three text filters and not again when the wait ends', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/task-browser')
    fireEvent.change(field('Definition key'), { target: { value: ' ord ' } })
    fireEvent.change(field('Assignee'), { target: { value: 'kermit' } })
    fireEvent.change(field('Candidate group'), { target: { value: 'sales' } })
    submit()
    await advance(0)
    expect(get).toHaveBeenCalledTimes(2)
    expect(queries()[1]).toEqual({
      processDefinitionKey: 'ord',
      assignee: 'kermit',
      candidateGroup: 'sales',
      unassigned: false,
      overdue: false,
    })
    expect(search).toBe('?definitionKey=ord&assignee=kermit&candidateGroup=sales')
    await advance(400)
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('names the table, makes Due sortable and writes the sort to the URL', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/task-browser')
    expect(screen.getByRole('table', { name: 'Open tasks' })).toBeTruthy()
    expect(taskIds()).toEqual(['t1', 't2', 't3'])
    fireEvent.click(screen.getByRole('button', { name: 'Due' }))
    await advance(0)
    expect(screen.getByRole('columnheader', { name: 'Due' }).getAttribute('aria-sort')).toBe(
      'ascending',
    )
    // By instant, not by text: t3 is due before t1; the task without a due date stays last.
    expect(taskIds()).toEqual(['t3', 't1', 't2'])
    expect(search).toBe('?sort=due%3Aasc')
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('shows the same order after a reload of a sorted URL', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/task-browser?sort=due:desc')
    expect(taskIds()).toEqual(['t1', 't3', 't2'])
    expect(screen.getByRole('columnheader', { name: 'Due' }).getAttribute('aria-sort')).toBe(
      'descending',
    )
  })

  it('shows the due date as a UTC <time>, not as raw text', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/task-browser')
    const times = screen.getByRole('table', { name: 'Open tasks' }).querySelectorAll('time')
    expect(times).toHaveLength(2)
    expect(times[0].getAttribute('datetime')).toBe('2026-01-02T03:04:05.000Z')
  })

  it('shows a failed request as an alert with a Retry that asks again', async () => {
    get.mockResolvedValueOnce({ data: undefined, error: {}, response: { status: 500 } })
    get.mockResolvedValue(ok(ROWS))
    await open('/task-browser')
    const alert = screen.getByRole('alert')
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    await advance(0)
    expect(get).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(taskIds()).toEqual(['t1', 't2', 't3'])
  })

  it('names the active filters on an empty answer and clears URL and fields in one click', async () => {
    get.mockResolvedValue(ok([]))
    await open('/task-browser?definitionKey=ord&unassigned=true')
    expect(screen.getByText(/No open tasks match/).textContent).toContain(
      'the active filters: definition key "ord", unassigned.',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    await advance(0)
    expect(search).toBe('')
    expect(field('Definition key').value).toBe('')
    expect(field('Unassigned').checked).toBe(false)
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull()
    await advance(400)
    expect(search).toBe('')
  })

  it('keeps the capped-engines line', async () => {
    get.mockResolvedValue(ok(ROWS, ['engine-b']))
    await open('/task-browser')
    expect(screen.getByText('Lower bound. Capped or unread engines: engine-b')).toBeTruthy()
  })

  it('counts a ticked task and sends the same bulk reassign as before', async () => {
    get.mockResolvedValue(ok(ROWS))
    submitBulk.mockResolvedValue({ id: 'job-1' })
    await open('/task-browser')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select t1' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select t3' }))
    expect(screen.getByText('2 selected (cap 200).')).toBeTruthy()
    const reassign = screen.getByRole<HTMLButtonElement>('button', { name: 'Reassign selected' })
    fireEvent.change(field('New assignee'), { target: { value: ' fozzie ' } })
    fireEvent.change(field('Reason'), { target: { value: 'too short' } })
    expect(reassign.disabled).toBe(true)
    fireEvent.change(field('Reason'), { target: { value: ' ten chars. ' } })
    expect(reassign.disabled).toBe(false)
    fireEvent.click(reassign)
    await advance(0)
    expect(submitBulk).toHaveBeenCalledTimes(1)
    expect(submitBulk).toHaveBeenCalledWith({
      verb: 'reassign-task',
      reason: 'ten chars.',
      assignee: 'fozzie',
      items: [
        { engineId: 'engine-a', instanceId: 'pi-1', jobId: 't1' },
        { engineId: 'engine-a', instanceId: 't3', jobId: 't3' },
      ],
    })
    expect(screen.getByText('0 selected (cap 200).')).toBeTruthy()
  })
})
