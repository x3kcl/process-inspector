// @vitest-environment jsdom
// P-30d (#868): the Deployments list on the kit (DataTable, QueryState, useUrlFilters,
// useDebouncedValue, Ts). Filter and sort live in the URL, typing is debounced, the states
// are the shared ones. Fake timers throughout, so steps advance the clock inside act()
// instead of using waitFor.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DeploymentsPage } from './DeploymentsPage'

type Init = { params?: { query?: Record<string, unknown> } } | undefined
const get = vi.fn<(path: string, init?: Init) => Promise<unknown>>()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: { GET: (path: string, init?: Init) => get(path, init) },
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
    deploymentId: 'dep:2',
    name: 'orders',
    deploymentTime: '2026-01-02T04:04:05+01:00',
  },
  { engineId: 'engine-b', deploymentId: 'dep:1', name: 'billing', deploymentTime: undefined },
  {
    engineId: 'engine-a',
    deploymentId: 'dep:3',
    name: 'claims',
    deploymentTime: '2025-12-31T23:00:00Z',
  },
]

function ok(deployments: unknown[], perEngine: Record<string, unknown> = {}) {
  return { data: { deployments, perEngine }, error: undefined, response: { status: 200 } }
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
        <DeploymentsPage />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await advance(0)
}

function queries(): unknown[] {
  return get.mock.calls.map(([, init]) => init?.params?.query)
}

function input(): HTMLInputElement {
  return screen.getByRole('textbox', { name: 'Deployment name' })
}

/** Enter in the filter field: the browser submits the form around it. */
function submit() {
  fireEvent.submit(input().closest('form') as HTMLFormElement)
}

/** The deployment names in body order. */
function names(): string[] {
  const body = screen.getAllByRole('rowgroup')[1]
  return within(body)
    .getAllByRole('row')
    .map((row) => within(row).getAllByRole('cell')[0].textContent)
}

describe('DeploymentsPage', () => {
  it('reads the name filter from the URL and asks once with it', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/deployments?name=ord')
    expect(input().value).toBe('ord')
    expect(get).toHaveBeenCalledTimes(1)
    expect(get.mock.calls[0][0]).toBe('/api/deployments')
    expect(queries()).toEqual([{ name: 'ord' }])
  })

  it('asks without a name when the URL has none', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/deployments')
    expect(input().value).toBe('')
    expect(queries()).toEqual([{}])
  })

  it('waits 400 ms after the last keystroke, then asks once and writes the URL', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/deployments')
    for (const value of ['o', 'or', 'ord']) fireEvent.change(input(), { target: { value } })
    await advance(399)
    expect(get).toHaveBeenCalledTimes(1)
    expect(search).toBe('')
    await advance(1)
    expect(queries()).toEqual([{}, { name: 'ord' }])
    expect(search).toBe('?name=ord')
    expect(input().value).toBe('ord')
  })

  it('asks at once on Enter and does not ask again when the wait ends', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/deployments')
    fireEvent.change(input(), { target: { value: ' ord ' } })
    submit()
    await advance(0)
    expect(queries()).toEqual([{}, { name: 'ord' }])
    expect(search).toBe('?name=ord')
    await advance(400)
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('keeps the rows on screen while a changed filter loads', async () => {
    get.mockResolvedValueOnce(ok(ROWS)).mockReturnValue(new Promise(() => {}))
    await open('/deployments')
    fireEvent.change(input(), { target: { value: 'x' } })
    submit()
    await advance(0)
    expect(get).toHaveBeenCalledTimes(2)
    expect(names()).toEqual(['orders', 'billing', 'claims'])
  })

  it('names the table, links each row to its detail page and shows Deployed as a UTC <time>', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/deployments')
    const table = screen.getByRole('table', { name: 'Deployments' })
    expect(names()).toEqual(['orders', 'billing', 'claims'])
    expect(screen.getByRole('link', { name: 'dep:2' }).getAttribute('href')).toBe(
      '/deployments/engine-a/dep%3A2',
    )
    const times = table.querySelectorAll('time')
    expect(times).toHaveLength(2)
    expect(times[0].getAttribute('datetime')).toBe('2026-01-02T03:04:05.000Z')
  })

  it('says so when nothing matches, and keeps the per-engine failure line', async () => {
    get.mockResolvedValue(
      ok([], {
        'engine-a': { ok: true },
        'engine-b': { ok: false, error: 'timed out' },
        'engine-c': { ok: false },
      }),
    )
    await open('/deployments?name=zzz')
    expect(screen.getByRole('cell', { name: 'No deployments match.' })).toBeTruthy()
    expect(screen.getAllByRole('status').map((line) => line.textContent)).toEqual([
      'engine-b: timed out',
      'engine-c: unreachable',
    ])
  })

  it('sorts by a header click and writes the sort to the URL', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/deployments?name=x')
    fireEvent.click(screen.getByRole('button', { name: 'Name' }))
    await advance(0)
    expect(screen.getByRole('columnheader', { name: 'Name' }).getAttribute('aria-sort')).toBe(
      'ascending',
    )
    expect(names()).toEqual(['billing', 'claims', 'orders'])
    expect(search).toBe('?name=x&sort=name%3Aasc')
    expect(get).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Deployed' }))
    await advance(0)
    expect(names()).toEqual(['claims', 'orders', 'billing'])
    expect(search).toBe('?name=x&sort=deployed%3Aasc')
  })

  it('makes all four columns sortable', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/deployments')
    expect(
      screen
        .getAllByRole('columnheader')
        .map((th) => [th.textContent, th.getAttribute('aria-sort')]),
    ).toEqual([
      ['Name', 'none'],
      ['Engine', 'none'],
      ['Deployed', 'none'],
      ['Id', 'none'],
    ])
  })

  it('shows the same filter and order after a reload of a sorted URL', async () => {
    get.mockResolvedValue(ok(ROWS))
    await open('/deployments?name=x&sort=name:desc')
    expect(input().value).toBe('x')
    expect(names()).toEqual(['orders', 'claims', 'billing'])
    expect(screen.getByRole('columnheader', { name: 'Name' }).getAttribute('aria-sort')).toBe(
      'descending',
    )
  })

  it('shows a failed request as an alert with a Retry that asks again', async () => {
    get.mockResolvedValueOnce({ data: undefined, error: {}, response: { status: 500 } })
    get.mockResolvedValue(ok(ROWS))
    await open('/deployments')
    const alert = screen.getByRole('alert')
    expect(alert.className).toContain('error-banner')
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    await advance(0)
    expect(get).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(names()).toEqual(['orders', 'billing', 'claims'])
  })

  it('shows a loading status until the first answer', async () => {
    get.mockReturnValue(new Promise(() => {}))
    await open('/deployments')
    expect(screen.getByRole('status').textContent).toBe('Loading deployments…')
    expect(screen.queryByRole('table')).toBeNull()
  })
})
