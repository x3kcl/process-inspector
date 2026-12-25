// @vitest-environment jsdom
// #871 (P-40): the rail's "Definition key" takes a fragment. Typing in the field reads the
// definition catalog once (cached, not once per keystroke). On submit the typed value is matched
// against it: an exact key or no match goes out as typed, exactly one partial match is replaced
// by its key, several render a pick list. The submit itself never waits: without a catalog
// answer the value goes out as typed. The SearchRequest always carries an exact key.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SearchRequest } from '../api/model'
import { SearchRail } from './SearchRail'

const def = (key: string, name: string) => ({ engineId: 'eng1', key, name, kind: 'BPMN' })
const CATALOG = {
  definitions: [
    def('acmeOrderOrchestrator', 'Acme order orchestrator'),
    def('payment', 'Card payment'),
    def('paymentRefund', 'Refund'),
    def('pay', 'Pay'),
  ],
  perEngine: { eng1: { ok: true, fetched: 4, total: 4 } },
}

let answer: () => Promise<unknown> = () =>
  Promise.resolve({ data: CATALOG, error: undefined, response: { status: 200 } })
// The rail's other reads (saved views) get an empty answer; only the catalog is counted.
const get = vi.fn<(path: string, init?: unknown) => Promise<unknown>>((path) =>
  path === '/api/definitions'
    ? answer()
    : Promise.resolve({ data: [], error: undefined, response: { status: 200 } }),
)
const catalogReads = () => get.mock.calls.filter((call) => call[0] === '/api/definitions')
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return { ...actual, api: { GET: (...a: [string, unknown]) => get(...a) } }
})

afterEach(() => {
  cleanup()
  get.mockClear()
  answer = () => Promise.resolve({ data: CATALOG, error: undefined, response: { status: 200 } })
})

let client: QueryClient
function renderRail(initial: SearchRequest | null) {
  const onSubmit = vi.fn<(request: SearchRequest) => void>()
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <SearchRail
        engines={[]}
        initial={initial}
        currentSearch={null}
        response={undefined}
        busy={false}
        collapsed={false}
        onToggle={() => undefined}
        onSubmit={onSubmit}
      />
    </QueryClientProvider>,
  )
  return onSubmit
}

const keyInput = () => screen.getByLabelText('Definition key')
const typeKey = (value: string) => {
  fireEvent.change(keyInput(), { target: { value } })
}
/** Types the value, then waits until the one catalog read has been answered. */
async function typeKeyAndLoad(value: string) {
  typeKey(value)
  await waitFor(() => {
    expect(catalogReads()).toHaveLength(1)
    expect(client.isFetching()).toBe(0)
  })
}
const search = () => {
  fireEvent.click(screen.getByRole('button', { name: /^Search/ }))
}
const submittedKeys = (onSubmit: ReturnType<typeof renderRail>) =>
  onSubmit.mock.calls.map((call) => call[0].processDefinitionKey)

describe('SearchRail definition key takes a fragment (#871)', () => {
  it('exactly one match: the typed fragment is replaced by that key', async () => {
    const onSubmit = renderRail({ statuses: ['FAILED'] })
    // One read for the whole edit, not one per keystroke.
    typeKey('o')
    typeKey('or')
    await typeKeyAndLoad('order')
    search()

    expect(submittedKeys(onSubmit)).toEqual(['acmeOrderOrchestrator'])
    expect(onSubmit.mock.calls[0]?.[0].statuses).toEqual(['FAILED'])
    expect(keyInput()).toHaveProperty('value', 'acmeOrderOrchestrator')
    expect(catalogReads()).toEqual([
      ['/api/definitions', { params: { query: { latestOnly: true } } }],
    ])
  })

  it('several matches: nothing is submitted until one is picked', async () => {
    const onSubmit = renderRail(null)
    await typeKeyAndLoad('refund')
    search()
    expect(submittedKeys(onSubmit)).toEqual(['paymentRefund'])
    onSubmit.mockClear()

    typeKey('ment')
    search()
    const picks = screen.getByRole('group', { name: 'Matching definitions' })
    expect(
      within(picks)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['payment — Card payment', 'paymentRefund — Refund'])
    expect(onSubmit).not.toHaveBeenCalled()

    fireEvent.click(within(picks).getByRole('button', { name: /^paymentRefund/ }))

    expect(submittedKeys(onSubmit)).toEqual(['paymentRefund'])
    expect(keyInput()).toHaveProperty('value', 'paymentRefund')
    expect(screen.queryByRole('group', { name: 'Matching definitions' })).toBeNull()
    // The second submit reused the cached catalog.
    expect(catalogReads()).toHaveLength(1)
  })

  it('editing the field drops a stale pick list', async () => {
    renderRail(null)
    await typeKeyAndLoad('ment')
    search()
    expect(screen.getByRole('group', { name: 'Matching definitions' })).not.toBeNull()

    typeKey('mentx')

    expect(screen.queryByRole('group', { name: 'Matching definitions' })).toBeNull()
  })

  it('an exact key goes out as typed even when other keys contain it', async () => {
    const onSubmit = renderRail(null)
    await typeKeyAndLoad('pay')
    search()

    expect(submittedKeys(onSubmit)).toEqual(['pay'])
    expect(screen.queryByRole('group', { name: 'Matching definitions' })).toBeNull()
  })

  it('no match goes out as typed', async () => {
    const onSubmit = renderRail(null)
    await typeKeyAndLoad('invoice')
    search()

    expect(submittedKeys(onSubmit)).toEqual(['invoice'])
  })

  it('a failed catalog read goes out as typed', async () => {
    answer = () =>
      Promise.resolve({ data: undefined, error: { status: 503 }, response: { status: 503 } })
    const onSubmit = renderRail(null)
    await typeKeyAndLoad('order')
    search()

    expect(submittedKeys(onSubmit)).toEqual(['order'])
  })

  it('a submit before the catalog answered does not wait: the value goes out as typed', () => {
    answer = () => new Promise(() => undefined)
    const onSubmit = renderRail(null)
    typeKey('order')
    search()

    expect(submittedKeys(onSubmit)).toEqual(['order'])
  })

  it('a key that came from the URL is submitted at once, without a catalog read', () => {
    const onSubmit = renderRail({ processDefinitionKey: 'order', statuses: ['FAILED'] })
    search()

    expect(submittedKeys(onSubmit)).toEqual(['order'])
    expect(catalogReads()).toEqual([])
  })
})
