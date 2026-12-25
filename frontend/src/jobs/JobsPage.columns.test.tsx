// @vitest-environment jsdom
// P-32b (#903): the Jobs page shows why a job failed, when it is due, how many retries are
// left and which definition it belongs to; it narrows to one engine, a due window and a
// definition through the URL, and offers the three system views of #515 as links.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JobsPage } from './JobsPage'

type Init = { params?: { query?: Record<string, unknown> } } | undefined
const get = vi.fn<(path: string, init?: Init) => Promise<unknown>>()
let engines: unknown[] = []
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: {
      GET: (path: string, init?: Init) =>
        path === '/api/jobs'
          ? get(path, init)
          : Promise.resolve({ data: engines, error: undefined, response: { status: 200 } }),
    },
  }
})

beforeEach(() => {
  vi.useFakeTimers()
  engines = [{ id: 'engine-a' }, { id: 'engine-b' }]
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  get.mockReset()
})

const ROWS = [
  {
    engineId: 'engine-a',
    jobId: 'job-1',
    processInstanceId: 'pi:1',
    processDefinitionId: 'order:3:901',
    elementId: 'chargeCard',
    retries: 2,
    dueDate: '2026-01-02T04:04:05+01:00',
    createTime: '2026-01-01T00:00:00Z',
    exceptionMessage: 'Connection refused\n\tat io.example.Charge.run(Charge.java:12)',
    lockOwner: 'worker-7',
  },
  // A CMMN job: no process instance, no process definition, nothing else known.
  { engineId: 'engine-b', jobId: 'job-2' },
  {
    engineId: 'engine-b',
    jobId: 'job-3',
    processInstanceId: 'pi:3',
    processDefinitionId: 'billing:1:7',
    retries: 0,
    dueDate: '2025-12-31T23:00:00Z',
  },
]

function ok(rows: unknown[]) {
  return {
    data: { lane: 'EXECUTABLE', rows, cappedEngines: [] },
    error: undefined,
    response: { status: 200 },
  }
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
  get.mockResolvedValue(ok(ROWS))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <JobsPage />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await advance(0)
}

function queries(): unknown[] {
  return get.mock.calls.map(([, init]) => init?.params?.query)
}

function engine(): HTMLSelectElement {
  return screen.getByRole('combobox', { name: 'Engine' })
}

function headers(): string[] {
  return screen.getAllByRole('columnheader').map((th) => th.textContent)
}

/** The cells of one body row, keyed by column header; a missing column fails the test. */
function row(index: number): Record<string, HTMLElement> {
  const body = screen.getAllByRole('rowgroup')[1]
  const cells = within(within(body).getAllByRole('row')[index]).getAllByRole('cell')
  const byHeader = Object.fromEntries(headers().map((header, at) => [header, cells[at]]))
  return new Proxy(byHeader, {
    get: (target, header: string) => {
      expect(Object.keys(target)).toContain(header)
      return target[header]
    },
  })
}

/** The job ids in body order. */
function jobs(): string[] {
  return [0, 1, 2].map((index) => row(index).Job.textContent)
}

describe('JobsPage columns', () => {
  it('has the columns an operator needs to judge a job', async () => {
    await open('/jobs')
    expect(headers()).toEqual(
      expect.arrayContaining([
        'Definition',
        'Element',
        'Retries',
        'Due',
        'Exception',
        'Lock owner',
        'Actions',
      ]),
    )
  })

  it('shows element, retries and lock owner of a job', async () => {
    await open('/jobs')
    const cells = row(0)
    expect(cells.Element.textContent).toBe('chargeCard')
    expect(cells.Retries.textContent).toBe('2')
    expect(cells['Lock owner'].textContent).toBe('worker-7')
    expect(row(2).Retries.textContent).toBe('0')
  })

  it('shows only the first line of the exception and keeps the full text in title', async () => {
    await open('/jobs')
    const cell = row(0).Exception
    expect(cell.textContent).toBe('Connection refused')
    expect(cell.querySelector('[title]')?.getAttribute('title')).toBe(ROWS[0].exceptionMessage)
  })

  it('renders Due as a UTC <time>', async () => {
    await open('/jobs')
    const time = row(0).Due.querySelector('time')
    expect(time?.getAttribute('datetime')).toBe('2026-01-02T03:04:05.000Z')
  })

  it('links the definition and the instance inside the app', async () => {
    await open('/jobs')
    const cells = row(0)
    expect(within(cells.Definition).getByRole('link').getAttribute('href')).toBe(
      '/definitions/engine-a/order%3A3%3A901',
    )
    expect(within(cells.Definition).getByRole('link').textContent).toBe('order:3:901')
    expect(within(cells.Instance).getByRole('link').getAttribute('href')).toBe(
      '/inspect/engine-a/pi%3A1',
    )
  })

  it('shows a dash and no link for what a CMMN job does not have', async () => {
    await open('/jobs')
    const cells = row(1)
    for (const header of ['Instance', 'Definition', 'Element', 'Retries', 'Due', 'Exception']) {
      expect([header, cells[header].textContent]).toEqual([header, '—'])
      expect(within(cells[header]).queryByRole('link')).toBeNull()
    }
    expect(cells['Lock owner'].textContent).toBe('—')
  })

  it('sorts by Retries and by Due, unknown values last', async () => {
    await open('/jobs')
    fireEvent.click(screen.getByRole('button', { name: 'Retries' }))
    await advance(0)
    expect(jobs()).toEqual(['job-3', 'job-1', 'job-2'])
    expect(search).toBe('?sort=retries%3Aasc')
    fireEvent.click(screen.getByRole('button', { name: 'Due' }))
    await advance(0)
    expect(jobs()).toEqual(['job-3', 'job-1', 'job-2'])
    fireEvent.click(screen.getByRole('button', { name: 'Due' }))
    await advance(0)
    expect(jobs()).toEqual(['job-1', 'job-3', 'job-2'])
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('sends engine, due window and definition from the URL', async () => {
    await open('/jobs?engine=engine-b&dueWithin=60&definition=d:1')
    expect(queries()).toEqual([
      { lane: 'executable', engineId: 'engine-b', dueWithinMinutes: 60, definitionId: 'd:1' },
    ])
    expect(engine().value).toBe('engine-b')
  })

  it('sends none of the three when the URL has none, and never a due window that is not a number', async () => {
    await open('/jobs?dueWithin=soon')
    expect(queries()).toEqual([{ lane: 'executable' }])
    expect(engine().value).toBe('')
  })

  it('offers every engine and All engines, and writes the choice to the URL at once', async () => {
    await open('/jobs?lane=timer')
    expect(
      within(engine())
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['All engines', 'engine-a', 'engine-b'])
    fireEvent.change(engine(), { target: { value: 'engine-a' } })
    await advance(0)
    expect(search).toBe('?lane=timer&engine=engine-a')
    expect(queries()).toEqual([{ lane: 'timer' }, { lane: 'timer', engineId: 'engine-a' }])
    fireEvent.change(engine(), { target: { value: '' } })
    await advance(0)
    expect(search).toBe('?lane=timer')
  })

  it('keeps an engine from the URL selected when the engine list does not have it', async () => {
    engines = []
    await open('/jobs?engine=engine-z')
    expect(engine().value).toBe('engine-z')
    expect(queries()).toEqual([{ lane: 'executable', engineId: 'engine-z' }])
  })

  it('names the filters that have no field, with a link that drops them', async () => {
    await open('/jobs?lane=timer&engine=engine-b&dueWithin=60&definition=d:1')
    const note = screen.getByText(/^Only jobs/)
    expect(note.textContent).toBe('Only jobs of definition d:1, due within 60 min. Show all')
    expect(within(note).getByRole('link', { name: 'Show all' }).getAttribute('href')).toBe(
      '/jobs?lane=timer&engine=engine-b',
    )
  })

  it('shows no such note without a due window or a definition', async () => {
    await open('/jobs?lane=timer&engine=engine-b&older=15')
    expect(screen.queryByText(/^Only jobs/)).toBeNull()
  })

  it('offers the three system views as links', async () => {
    await open('/jobs')
    const views = screen.getByRole('navigation', { name: 'Job views' })
    expect(
      within(views)
        .getAllByRole('link')
        .map((link) => [link.textContent, link.getAttribute('href')]),
    ).toEqual([
      ['Timers due in the next hour', '/jobs?lane=timer&dueWithin=60'],
      ['Executable older than 15 min', '/jobs?lane=executable&older=15'],
      ['Dead-letter', '/jobs?lane=deadletter'],
    ])
  })

  it('applies a view on a click: lane, age and due window change together', async () => {
    await open('/jobs?lane=deadletter&older=30')
    fireEvent.click(screen.getByRole('link', { name: 'Timers due in the next hour' }))
    await advance(0)
    expect(queries()).toEqual([
      { lane: 'deadletter', olderThanMinutes: 30 },
      { lane: 'timer', dueWithinMinutes: 60 },
    ])
    await advance(400)
    expect(get).toHaveBeenCalledTimes(2)
    expect(search).toBe('?lane=timer&dueWithin=60')
  })
})
