// @vitest-environment jsdom
// #871 (P-40): a "not found" in the omnibox is no dead end. The panel offers a business-key
// "contains" search and the process definitions whose key or name contains the text, read once
// from the definition catalog (GET /api/definitions?latestOnly=true) and only when the resolve
// came back empty. The honesty line stays.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EngineDto, ResolveResponse } from '../api/model'
import { Omnibox } from './Omnibox'

const resolveQuery = vi.hoisted(() => vi.fn<(q: string) => Promise<ResolveResponse>>())
vi.mock('../api/queries', () => ({ resolveQuery }))
vi.mock('../api/useEngines', () => ({ useEngines: vi.fn() }))

let catalog: unknown = { definitions: [], perEngine: {} }
const get = vi.fn<(path: string, init?: unknown) => Promise<unknown>>(() =>
  Promise.resolve({ data: catalog, error: undefined, response: { status: 200 } }),
)
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return { ...actual, api: { GET: (...a: [string, unknown]) => get(...a) } }
})

afterEach(() => {
  cleanup()
  get.mockClear()
})

const ENGINE: EngineDto = { id: 'eng1', lifecycle: 'active', reachable: true }
const def = (key: string, name: string, kind = 'BPMN') => ({ engineId: 'eng1', key, name, kind })

async function submit(query: string, response: ResolveResponse) {
  const { useEngines } = await import('../api/useEngines')
  vi.mocked(useEngines).mockReturnValue({ data: [ENGINE] } as ReturnType<typeof useEngines>)
  resolveQuery.mockResolvedValue(response)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Omnibox />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  fireEvent.change(screen.getByRole('textbox'), { target: { value: query } })
  // Typing alone reads nothing.
  expect(get).not.toHaveBeenCalled()
  fireEvent.submit(screen.getByRole('search'))
  return await screen.findByRole('region', { name: 'Resolve results' })
}

const notFound = (query: string): ResolveResponse => ({
  query,
  matches: [],
  perEngine: { eng1: { ok: true } },
})
const hrefs = (panel: HTMLElement) =>
  within(panel)
    .queryAllByRole('link')
    .map((a) => a.getAttribute('href'))

describe('Omnibox not-found fallbacks (#871)', () => {
  it('offers a business-key contains search and the matching definition', async () => {
    catalog = {
      definitions: [
        def('acmeOrderOrchestrator', 'Acme order orchestrator'),
        def('payment', 'Card payment'),
      ],
      perEngine: { eng1: { ok: true, fetched: 2, total: 2 } },
    }
    const panel = await submit('order', notFound('order'))

    const byKey = within(panel).getByRole('link', {
      name: 'Search business keys containing “order”',
    })
    expect(byKey.getAttribute('href')).toBe('/search?businessKeyLike=order')
    const byDefinition = await within(panel).findByRole('link', { name: /acmeOrderOrchestrator/ })
    expect(byDefinition.getAttribute('href')).toBe('/search?definitionKey=acmeOrderOrchestrator')
    expect(hrefs(panel)).toEqual([
      '/search?businessKeyLike=order',
      '/search?definitionKey=acmeOrderOrchestrator',
    ])
    // The honesty lines stay.
    expect(panel.textContent).toContain(
      'No ID and no whole business key matches “order” on any reachable engine',
    )
    expect(panel.textContent).toContain('resolved against 1 of 1 engines')
    expect(panel.textContent).not.toContain('first matches')
    // One catalog read, latest versions only.
    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith('/api/definitions', {
      params: { query: { latestOnly: true } },
    })
  })

  it('leads with the business-key search, the no-match line comes after it (#998)', async () => {
    catalog = {
      definitions: [def('orderFlow', 'Order flow')],
      perEngine: { eng1: { ok: true, fetched: 1, total: 1 } },
    }
    const panel = await submit('order', notFound('order'))
    await within(panel).findByRole('link', { name: /orderFlow/ })

    const text = panel.textContent
    expect(text.startsWith('Search business keys containing “order”')).toBe(true)
    expect(text).not.toContain('not found')
    // Then the other way on, then what was checked, engine by engine.
    const at = ['orderFlow', 'No ID and no whole business key', 'resolved against'].map((part) =>
      text.indexOf(part),
    )
    expect(at).not.toContain(-1)
    expect(at).toEqual([...at].sort((a, b) => a - b))
  })

  it('following a fallback link closes the panel and clears the box', async () => {
    catalog = { definitions: [], perEngine: {} }
    const panel = await submit('order', notFound('order'))

    fireEvent.click(within(panel).getByRole('link', { name: /business keys containing/ }))

    expect(screen.queryByRole('region', { name: 'Resolve results' })).toBeNull()
    expect(screen.getByRole('textbox')).toHaveProperty('value', '')
  })

  it('shows at most 5 definitions and says how many matched', async () => {
    catalog = {
      definitions: ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((s) => def(`order${s}`, `Order ${s}`)),
      perEngine: { eng1: { ok: true, fetched: 7, total: 7 } },
    }
    const panel = await submit('order', notFound('order'))

    await within(panel).findByRole('link', { name: /ordera/ })
    expect(hrefs(panel)).toEqual([
      '/search?businessKeyLike=order',
      '/search?definitionKey=ordera',
      '/search?definitionKey=orderb',
      '/search?definitionKey=orderc',
      '/search?definitionKey=orderd',
      '/search?definitionKey=ordere',
    ])
    expect(panel.textContent).toContain('first 5 of 7 matching definitions')
  })

  it('says "first matches" when the catalog itself was capped', async () => {
    catalog = {
      definitions: [def('orderFlow', 'Order flow')],
      perEngine: { eng1: { ok: true, fetched: 50, total: 80 } },
    }
    const panel = await submit('order', notFound('order'))

    await within(panel).findByRole('link', { name: /orderFlow/ })
    expect(panel.textContent).toContain('first matches')
  })

  it('no matching definition: only the business-key search is offered', async () => {
    catalog = {
      definitions: [def('payment', 'Card payment'), def('orderCase', 'Order case', 'CMMN')],
      perEngine: { eng1: { ok: true, fetched: 2, total: 2 } },
    }
    const panel = await submit('order', notFound('order'))

    await waitFor(() => {
      expect(get).toHaveBeenCalledTimes(1)
    })
    await waitFor(() => {
      expect(panel.textContent).toContain('No process definition matches “order”')
    })
    expect(hrefs(panel)).toEqual(['/search?businessKeyLike=order'])
  })

  it('a resolve with matches reads no catalog and offers no fallback', async () => {
    catalog = { definitions: [def('orderFlow', 'Order flow')], perEngine: {} }
    const panel = await submit('order', {
      query: 'order',
      matches: [
        { kind: 'TASK', engineId: 'eng1', compositeId: 'eng1:1', processInstanceId: '1' },
        { kind: 'JOB', engineId: 'eng1', compositeId: 'eng1:2', processInstanceId: '2' },
      ],
      perEngine: { eng1: { ok: true } },
    })

    expect(within(panel).getAllByRole('button')).toHaveLength(2)
    expect(hrefs(panel)).toEqual([])
    expect(get).not.toHaveBeenCalled()
  })
})
