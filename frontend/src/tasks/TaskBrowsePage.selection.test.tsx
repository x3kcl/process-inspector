// @vitest-environment jsdom
// P-37 (#907): the selection of the task browser never holds a task that is not on screen,
// so a bulk action cannot touch a hidden task; the task name links to the instance's Tasks
// tab and the task id has a column of its own.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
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

const T1 = {
  engineId: 'engine-a',
  taskId: 't1',
  name: 'Approve order',
  assignee: 'kermit',
  processInstanceId: 'pi:1',
}
const T2 = { engineId: 'engine-b', taskId: 't2', name: 'Check stock', processInstanceId: 'pi-2' }
const T3 = { engineId: 'engine-a', taskId: 't3', name: 'Standalone task' }

function ok(rows: unknown[]) {
  return { data: { rows, cappedEngines: [] }, error: undefined, response: { status: 200 } }
}

/** Lets promises settle and moves the fake clock by `ms`. */
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

async function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/task-browser']}>
        <TaskBrowsePage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await advance(0)
}

function field(label: string): HTMLInputElement {
  return screen.getByLabelText(label)
}

function button(name: string): HTMLButtonElement {
  return screen.getByRole('button', { name })
}

function tick(taskId: string) {
  fireEvent.click(screen.getByRole('checkbox', { name: `Select ${taskId}` }))
}

/** Reason and new assignee as a valid bulk action needs them. */
function fillRail() {
  fireEvent.change(field('New assignee'), { target: { value: 'fozzie' } })
  fireEvent.change(field('Reason'), { target: { value: 'handover to fozzie' } })
}

/** The cell of the row holding `taskId`'s checkbox, in the column headed `header`. */
function cell(taskId: string, header: string): HTMLElement {
  const index = screen.getAllByRole('columnheader').findIndex((th) => th.textContent === header)
  expect(index).toBeGreaterThanOrEqual(0)
  const row = screen.getByRole('checkbox', { name: `Select ${taskId}` }).closest('tr')
  return within(row as HTMLElement).getAllByRole('cell')[index]
}

describe('TaskBrowsePage selection', () => {
  it('counts nothing and disables both bulk buttons once a filter emptied the list', async () => {
    get.mockResolvedValueOnce(ok([T1, T2])).mockResolvedValue(ok([]))
    await open()
    tick('t1')
    fillRail()
    expect(screen.getByText('1 selected (cap 200).')).toBeTruthy()
    expect(button('Reassign selected').disabled).toBe(false)
    expect(button('Return selected to team').disabled).toBe(false)
    fireEvent.click(field('Overdue'))
    await advance(0)
    expect(screen.queryByRole('checkbox', { name: 'Select t1' })).toBeNull()
    expect(screen.getByText('0 selected (cap 200).')).toBeTruthy()
    expect(button('Reassign selected').disabled).toBe(true)
    expect(button('Return selected to team').disabled).toBe(true)
  })

  it('reassigns only the ticked task that is still listed after a filter change', async () => {
    get.mockResolvedValueOnce(ok([T1, T2])).mockResolvedValue(ok([T2]))
    submitBulk.mockResolvedValue({ id: 'job-1' })
    await open()
    tick('t1')
    tick('t2')
    fillRail()
    expect(screen.getByText('2 selected (cap 200).')).toBeTruthy()
    fireEvent.click(field('Unassigned'))
    await advance(0)
    expect(screen.getByText('1 selected (cap 200).')).toBeTruthy()
    fireEvent.click(button('Reassign selected'))
    await advance(0)
    expect(submitBulk).toHaveBeenCalledTimes(1)
    expect(submitBulk).toHaveBeenCalledWith({
      verb: 'reassign-task',
      reason: 'handover to fozzie',
      assignee: 'fozzie',
      items: [{ engineId: 'engine-b', instanceId: 'pi-2', jobId: 't2' }],
    })
  })

  it('returns only the listed task to the team when the next answer dropped the other', async () => {
    get.mockResolvedValueOnce(ok([T1, T2])).mockResolvedValue(ok([T1]))
    submitBulk.mockResolvedValue({ id: 'job-2' })
    await open()
    tick('t1')
    tick('t2')
    fillRail()
    fireEvent.click(field('Overdue'))
    await advance(0)
    fireEvent.click(button('Return selected to team'))
    await advance(0)
    expect(submitBulk).toHaveBeenCalledWith({
      verb: 'unassign-task',
      reason: 'handover to fozzie',
      items: [{ engineId: 'engine-a', instanceId: 'pi:1', jobId: 't1' }],
    })
  })

  it('shows a ticked task as ticked and counted again when it comes back', async () => {
    get
      .mockResolvedValueOnce(ok([T1, T2]))
      .mockResolvedValueOnce(ok([]))
      .mockResolvedValue(ok([T1, T2]))
    await open()
    tick('t1')
    fireEvent.click(field('Overdue'))
    await advance(0)
    expect(screen.getByText('0 selected (cap 200).')).toBeTruthy()
    fireEvent.click(field('Unassigned'))
    await advance(0)
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Select t1' }).checked).toBe(true)
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Select t2' }).checked).toBe(
      false,
    )
    expect(screen.getByText('1 selected (cap 200).')).toBeTruthy()
  })

  it('links the task name to the Tasks tab of its process instance', async () => {
    get.mockResolvedValue(ok([T1, T2, T3]))
    await open()
    expect(screen.getByRole('link', { name: 'Approve order' }).getAttribute('href')).toBe(
      '/inspect/engine-a/pi%3A1?tab=tasks',
    )
    expect(screen.getByRole('link', { name: 'Check stock' }).getAttribute('href')).toBe(
      '/inspect/engine-b/pi-2?tab=tasks',
    )
  })

  it('shows the name of a task without a process instance as text, not as a link', async () => {
    get.mockResolvedValue(ok([T1, T3]))
    await open()
    expect(cell('t3', 'Task').textContent).toBe('Standalone task')
    expect(screen.queryByRole('link', { name: 'Standalone task' })).toBeNull()
    expect(screen.getAllByRole('link')).toHaveLength(1)
  })

  it('shows the task id in a Task id column of its own', async () => {
    get.mockResolvedValue(ok([T1, T3]))
    await open()
    expect(cell('t1', 'Task').textContent).toBe('Approve order')
    expect(cell('t1', 'Task id').textContent).toBe('t1')
    expect(cell('t1', 'Task id').querySelector('code')?.textContent).toBe('t1')
    expect(cell('t3', 'Task id').textContent).toBe('t3')
  })
})
