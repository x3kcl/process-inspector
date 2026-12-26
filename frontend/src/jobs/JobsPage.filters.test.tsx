// @vitest-environment jsdom
// #979: the has-exception and element filters of the Jobs page. Both live in the URL and go to
// the engine; an engine that ignored a filter is named, its jobs are not in the list.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JobsPage } from './JobsPage'

type Init = { params?: { query?: Record<string, unknown> } } | undefined
const get = vi.fn<(path: string, init?: Init) => Promise<unknown>>()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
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

function ok(page: Record<string, unknown> = {}) {
  return {
    data: { lane: 'EXECUTABLE', rows: [], cappedEngines: [], filterIgnoredEngines: [], ...page },
    error: undefined,
    response: { status: 200 },
  }
}

let search = ''
function LocationProbe() {
  search = useLocation().search
  return null
}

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
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await advance(0)
}

function queries(): unknown[] {
  return get.mock.calls.map(([, init]) => init?.params?.query)
}

describe('JobsPage exception and element filters', () => {
  it('sends both filters from the URL', async () => {
    get.mockResolvedValue(ok())
    await open('/jobs?exception=true&element=chargeCard')
    expect(queries()).toEqual([
      { lane: 'executable', withException: true, elementId: 'chargeCard' },
    ])
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'With exception' }).checked).toBe(
      true,
    )
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Element id' }).value).toBe(
      'chargeCard',
    )
  })

  it('writes the checkbox to the URL and asks at once', async () => {
    get.mockResolvedValue(ok())
    await open('/jobs')
    fireEvent.click(screen.getByRole('checkbox', { name: 'With exception' }))
    await advance(0)
    expect(search).toBe('?exception=true')
    expect(queries()).toEqual([{ lane: 'executable' }, { lane: 'executable', withException: true }])
  })

  it('sends a typed element 400 ms after the last keystroke, once and trimmed', async () => {
    get.mockResolvedValue(ok())
    await open('/jobs')
    const field = screen.getByRole('textbox', { name: 'Element id' })
    fireEvent.change(field, { target: { value: 'charge' } })
    fireEvent.change(field, { target: { value: ' chargeCard ' } })
    await advance(399)
    expect(get).toHaveBeenCalledTimes(1)
    await advance(1)
    expect(search).toBe('?element=chargeCard')
    expect(queries()).toEqual([
      { lane: 'executable' },
      { lane: 'executable', elementId: 'chargeCard' },
    ])
  })

  it('names the engines that cannot apply a filter', async () => {
    get.mockResolvedValue(ok({ filterIgnoredEngines: ['legacy-1', 'legacy-2'] }))
    await open('/jobs?element=chargeCard')
    expect(screen.getByRole('status').textContent).toBe(
      'Not in this list: legacy-1, legacy-2. These engines cannot apply a filter you set, so their jobs are left out.',
    )
  })

  it('keeps both filters in the Show all link of a narrowed list', async () => {
    get.mockResolvedValue(ok())
    await open('/jobs?exception=true&element=chargeCard&dueWithin=60')
    expect(screen.getByRole('link', { name: 'Show all' }).getAttribute('href')).toBe(
      '/jobs?exception=true&element=chargeCard',
    )
  })
})
