// @vitest-environment jsdom
// P-31-jobs (#902): the Jobs page on the list kit. Lane, age and sort live in the URL, a typed
// age reaches the request after 400 ms and never as NaN, and the loading, error and empty
// states are the shared ones. Fake timers throughout (same harness as DeploymentsPage.test).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { Link, MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JobsPage } from './JobsPage'

type Init = { params?: { query?: Record<string, unknown> } } | undefined
const get = vi.fn<(path: string, init?: Init) => Promise<unknown>>()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    // Only the jobs read is recorded and scripted; any other read of the page (the engine
    // list of a filter, say) gets an empty answer and does not count as a jobs request.
    api: {
      GET: (path: string, init?: Init) =>
        path === '/api/jobs'
          ? get(path, init)
          : Promise.resolve({ data: [], error: undefined, response: { status: 200 } }),
    },
  }
})

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  get.mockReset()
})

const ROWS = [
  {
    engineId: 'engine-a',
    jobId: 'job-2',
    processInstanceId: 'pi:2',
    createTime: '2026-01-02T04:04:05+01:00',
  },
  { engineId: 'engine-b', jobId: 'job-1', processInstanceId: undefined, createTime: undefined },
  {
    engineId: 'engine-a',
    jobId: 'job-3',
    processInstanceId: 'pi:3',
    createTime: '2025-12-31T23:00:00Z',
  },
]

function ok(rows: unknown[], cappedEngines: string[] = []) {
  return {
    data: { lane: 'EXECUTABLE', rows, cappedEngines },
    error: undefined,
    response: { status: 200 },
  }
}

let search = ''
let pathname = ''
function LocationProbe() {
  const location = useLocation()
  search = location.search
  pathname = location.pathname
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
        <JobsPage />
        <Link to="/jobs?lane=timer&older=15">outside link</Link>
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await advance(0)
}

function queries(): unknown[] {
  return get.mock.calls.map(([, init]) => init?.params?.query)
}

function lane(): HTMLSelectElement {
  return screen.getByRole('combobox', { name: 'Lane' })
}

function age(): HTMLInputElement {
  return screen.getByRole('textbox', { name: 'Older than minutes' })
}

/** The job ids in body order. */
function jobs(): string[] {
  const body = screen.getAllByRole('rowgroup')[1]
  return within(body)
    .getAllByRole('row')
    .map((row) => within(row).getAllByRole('cell')[1].textContent)
}

describe('JobsPage', () => {
  it('reads lane and age from the URL and asks once with them', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/jobs?lane=timer&older=30')
    expect(lane().value).toBe('timer')
    expect(age().value).toBe('30')
    expect(get).toHaveBeenCalledTimes(1)
    expect(get.mock.calls[0][0]).toBe('/api/jobs')
    expect(queries()).toEqual([{ lane: 'timer', olderThanMinutes: 30 }])
  })

  it('asks for the executable lane without an age when the URL has no params', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/jobs')
    expect(lane().value).toBe('executable')
    expect(age().value).toBe('')
    expect(queries()).toEqual([{ lane: 'executable' }])
  })

  it('writes a chosen lane to the URL and asks at once', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/jobs')
    fireEvent.change(lane(), { target: { value: 'deadletter' } })
    await advance(0)
    expect(search).toBe('?lane=deadletter')
    expect(queries()).toEqual([{ lane: 'executable' }, { lane: 'deadletter' }])
  })

  it('waits 400 ms after the last keystroke, then asks once with the age', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/jobs')
    for (const value of ['1', '15']) fireEvent.change(age(), { target: { value } })
    await advance(399)
    expect(get).toHaveBeenCalledTimes(1)
    expect(search).toBe('')
    await advance(1)
    expect(queries()).toEqual([
      { lane: 'executable' },
      { lane: 'executable', olderThanMinutes: 15 },
    ])
    expect(search).toBe('?older=15')
    expect(age().value).toBe('15')
  })

  it('asks at once on Enter and does not ask again when the wait ends', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/jobs')
    fireEvent.change(age(), { target: { value: ' 15 ' } })
    fireEvent.submit(age().closest('form') as HTMLFormElement)
    await advance(0)
    expect(queries()).toEqual([
      { lane: 'executable' },
      { lane: 'executable', olderThanMinutes: 15 },
    ])
    await advance(400)
    expect(get).toHaveBeenCalledTimes(2)
  })

  it.each(['abc', '-5', '1.5', '1e3'])(
    'never sends an age for "%s" and shows a hint',
    async (value) => {
      get.mockResolvedValue(ok(ROWS))
      await open('/jobs')
      expect(screen.queryByText('Enter whole minutes, for example 15.')).toBeNull()
      fireEvent.change(age(), { target: { value } })
      await advance(400)
      expect(queries()).toEqual([{ lane: 'executable' }])
      expect(screen.getByText('Enter whole minutes, for example 15.')).toBeTruthy()
      expect(age().getAttribute('aria-invalid')).toBe('true')
    },
  )

  it('ignores an age in the URL that is not a number', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/jobs?older=abc')
    expect(queries()).toEqual([{ lane: 'executable' }])
    expect(screen.getByText('Enter whole minutes, for example 15.')).toBeTruthy()
  })

  it('takes lane and age from a link to the same page', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/jobs?older=30')
    fireEvent.click(screen.getByRole('link', { name: 'outside link' }))
    await advance(0)
    expect(lane().value).toBe('timer')
    expect(age().value).toBe('15')
    expect(queries()).toEqual([
      { lane: 'executable', olderThanMinutes: 30 },
      { lane: 'timer', olderThanMinutes: 15 },
    ])
    await advance(400)
    expect(get).toHaveBeenCalledTimes(2)
    expect(search).toBe('?lane=timer&older=15')
  })

  it('shows a loading status until the first answer', async () => {
    get.mockReturnValue(new Promise(() => {}))
    await open('/jobs')
    expect(screen.getByRole('status').textContent).toBe('Loading jobs…')
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('shows a failed request as an alert with a Retry that asks again', async () => {
    get.mockResolvedValueOnce({ data: undefined, error: {}, response: { status: 500 } })
    get.mockResolvedValue(ok(ROWS))
    await open('/jobs')
    const alert = screen.getByRole('alert')
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    await advance(0)
    expect(get).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(jobs()).toEqual(['job-2', 'job-1', 'job-3'])
  })

  it('says so when the lane has no matching job', async () => {
    get.mockResolvedValue(ok([]))
    await open('/jobs?lane=suspended')
    expect(screen.getByRole('cell', { name: 'No jobs in this lane match.' })).toBeTruthy()
  })

  it('names the capped engines in a status line', async () => {
    get.mockResolvedValue(ok(ROWS, ['engine-a', 'engine-b']))
    await open('/jobs')
    expect(screen.getByRole('status').textContent).toBe(
      'Lower bound. Capped or unread engines: engine-a, engine-b',
    )
  })

  it('names the table, links the instance inside the app and shows Created as a UTC <time>', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/jobs')
    const table = screen.getByRole('table', { name: 'Jobs' })
    expect(jobs()).toEqual(['job-2', 'job-1', 'job-3'])
    expect(screen.getByRole('link', { name: 'pi:2' }).getAttribute('href')).toBe(
      '/inspect/engine-a/pi%3A2',
    )
    const times = table.querySelectorAll('time')
    expect(times).toHaveLength(2)
    expect(times[0].getAttribute('datetime')).toBe('2026-01-02T03:04:05.000Z')
    // The row without an instance: a dash, no link.
    const second = within(screen.getAllByRole('rowgroup')[1]).getAllByRole('row')[1]
    expect(within(second).queryByRole('link')).toBeNull()
    expect(within(second).getAllByRole('cell')[2].textContent).toBe('—')
  })

  it('follows an instance link inside the app, without a full page load', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/jobs')
    fireEvent.click(screen.getByRole('link', { name: 'pi:2' }))
    await advance(0)
    // Only a router link moves the router; a plain <a href> would leave it at /jobs.
    expect(pathname).toBe('/inspect/engine-a/pi%3A2')
  })

  it('sorts by Created on a header click, by instant, and writes the sort to the URL', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/jobs?lane=timer')
    fireEvent.click(screen.getByRole('button', { name: 'Created' }))
    await advance(0)
    expect(jobs()).toEqual(['job-3', 'job-2', 'job-1'])
    expect(search).toBe('?lane=timer&sort=created%3Aasc')
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('shows the same lane, age and order after a reload of a sorted URL', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/jobs?lane=timer&older=30&sort=created:desc')
    expect(lane().value).toBe('timer')
    expect(age().value).toBe('30')
    expect(jobs()).toEqual(['job-2', 'job-3', 'job-1'])
    expect(screen.getByRole('columnheader', { name: 'Created' }).getAttribute('aria-sort')).toBe(
      'descending',
    )
  })
})
