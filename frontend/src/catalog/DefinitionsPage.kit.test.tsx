// @vitest-environment jsdom
// P-31-defs (#910): the Definitions page on the list kit. Filters and sort live in the URL,
// typing reaches the request once per pause, one row per definition key and kind, and the
// Instances link opens a search the search page can read.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DefinitionsPage } from './DefinitionsPage'

type Init = { params?: { query?: Record<string, unknown> } } | undefined
const get = vi.fn<(path: string, init?: Init) => Promise<unknown>>()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: { GET: (path: string, init?: Init) => get(path, init) },
  }
})

function definition(engineId: string, definitionId: string, runningCount: number) {
  return {
    engineId,
    kind: 'BPMN',
    definitionId,
    key: 'alpha',
    name: 'Alpha',
    version: 2,
    latest: true,
    suspended: false,
    runningCount,
    countLowerBound: false,
    protectedDefinition: false,
  }
}

const CATALOG = {
  countsBounded: false,
  perEngine: {
    'engine-a': { ok: true, fetched: 1, total: 1 },
    'engine-b': { ok: true, fetched: 1, total: 1 },
  },
  definitions: [definition('engine-a', 'alpha:2:aaa', 3), definition('engine-b', 'alpha:2:bbb', 4)],
}

beforeEach(() => {
  vi.useFakeTimers()
  get.mockImplementation((path: string) =>
    Promise.resolve({
      data: path === '/api/definitions' ? CATALOG : {},
      error: undefined,
      response: { status: 200 },
    }),
  )
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  get.mockReset()
})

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
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <DefinitionsPage />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await advance(0)
  return view
}

/** The queries of every /api/definitions request so far. */
function catalogQueries(): unknown[] {
  return get.mock.calls
    .filter(([path]) => path === '/api/definitions')
    .map(([, init]) => init?.params?.query)
}

function bodyRows(): HTMLElement[] {
  const table = screen.getByRole('table')
  return within(table.querySelector('tbody') as HTMLElement).getAllByRole('row')
}

describe('DefinitionsPage on the list kit', () => {
  it('sends one request per pause in typing and keeps the key in the URL', async () => {
    await open('/definitions')
    expect(catalogQueries()).toHaveLength(1)
    fireEvent.change(screen.getByRole('textbox', { name: 'Definition key' }), {
      target: { value: 'ord' },
    })
    await advance(399)
    expect(catalogQueries()).toHaveLength(1)
    expect(search).toBe('')
    await advance(1)
    expect(catalogQueries()).toHaveLength(2)
    expect(catalogQueries()[1]).toEqual({ key: 'ord', latestOnly: true })
    expect(search).toBe('?key=ord')
  })

  it('restores key, all versions and sort from the URL', async () => {
    await open('/definitions?key=a&versions=all&sort=running:desc')
    expect(catalogQueries()).toEqual([{ key: 'a', latestOnly: false }])
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Definition key' }).value).toBe(
      'a',
    )
    const running = screen.queryByRole('columnheader', { name: 'Running' })
    expect(running?.getAttribute('aria-sort')).toBe('descending')
  })

  it('shows one row per definition key with a link per engine', async () => {
    await open('/definitions')
    expect(bodyRows()).toHaveLength(1)
    const row = bodyRows()[0]
    expect(within(row).queryByRole('link', { name: 'engine-a v2' })?.getAttribute('href')).toBe(
      '/definitions/engine-a/alpha%3A2%3Aaaa',
    )
    expect(within(row).queryByRole('link', { name: 'engine-b v2' })?.getAttribute('href')).toBe(
      '/definitions/engine-b/alpha%3A2%3Abbb',
    )
    // Running is the sum over the engines of the row.
    expect(within(row).queryByText('7')).not.toBeNull()
  })

  it('links Instances to a search by definition key', async () => {
    await open('/definitions')
    const links = screen.getAllByRole('link', { name: 'Instances' })
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/search?definitionKey=alpha'])
  })

  it('names the table Definitions', async () => {
    await open('/definitions')
    expect(screen.queryByRole('table', { name: 'Definitions' })).not.toBeNull()
  })

  it('renders inside the padded list-page container', async () => {
    const { container } = await open('/definitions')
    expect(container.firstElementChild?.className).toBe('list-page')
  })
})
