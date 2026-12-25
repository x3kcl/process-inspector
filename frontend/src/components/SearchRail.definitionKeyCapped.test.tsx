// @vitest-environment jsdom
// #871 (P-40): the definition catalog may be incomplete — capped per engine, or an engine did
// not answer. Then the only match of a typed value is not proof that the value is a fragment:
// it may be a real key outside the fetched list. The rail must not rewrite it silently, and
// every pick list offers the value as typed.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SearchRequest } from '../api/model'
import { SearchRail } from './SearchRail'

const def = (key: string, name: string) => ({ engineId: 'eng1', key, name, kind: 'BPMN' })
const DEFINITIONS = [
  def('invoiceApproval', 'Invoice approval'),
  def('payment', 'Card payment'),
  def('paymentRefund', 'Refund'),
]
const CAPPED = { eng1: { ok: true, fetched: 50, total: 80 } }
const COMPLETE = { eng1: { ok: true, fetched: 3, total: 3 } }

let perEngine: Record<string, unknown> = CAPPED
const get = vi.fn<(path: string, init?: unknown) => Promise<unknown>>((path) =>
  Promise.resolve({
    data: path === '/api/definitions' ? { definitions: DEFINITIONS, perEngine } : [],
    error: undefined,
    response: { status: 200 },
  }),
)
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return { ...actual, api: { GET: (...a: [string, unknown]) => get(...a) } }
})

afterEach(() => {
  cleanup()
  get.mockClear()
  perEngine = CAPPED
})

async function searchFor(value: string) {
  const onSubmit = vi.fn<(request: SearchRequest) => void>()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <SearchRail
        engines={[]}
        initial={{ statuses: ['FAILED'] }}
        currentSearch={null}
        response={undefined}
        busy={false}
        collapsed={false}
        onToggle={() => undefined}
        onSubmit={onSubmit}
      />
    </QueryClientProvider>,
  )
  fireEvent.change(screen.getByLabelText('Definition key'), { target: { value } })
  await waitFor(() => {
    expect(get.mock.calls.filter((call) => call[0] === '/api/definitions')).toHaveLength(1)
    expect(client.isFetching()).toBe(0)
  })
  fireEvent.click(screen.getByRole('button', { name: 'Search' }))
  return onSubmit
}
const pickTexts = () =>
  within(screen.getByRole('group', { name: 'Matching definitions' }))
    .getAllByRole('button')
    .map((b) => b.textContent)
const asTyped = (value: string) => screen.getByRole('button', { name: `Use “${value}” as typed` })

describe('SearchRail definition key with an incomplete catalog (#871)', () => {
  it('capped catalog, one partial match: asks instead of rewriting the typed key', async () => {
    const onSubmit = await searchFor('invoice')

    expect(onSubmit).not.toHaveBeenCalled()
    expect(pickTexts()).toEqual(['invoiceApproval — Invoice approval'])

    fireEvent.click(asTyped('invoice'))

    expect(onSubmit.mock.calls.map((call) => call[0])).toEqual([
      { statuses: ['FAILED'], processDefinitionKey: 'invoice' },
    ])
    expect(screen.getByLabelText('Definition key')).toHaveProperty('value', 'invoice')
    expect(screen.queryByRole('group', { name: 'Matching definitions' })).toBeNull()
  })

  it('an engine that did not answer counts as incomplete too', async () => {
    perEngine = { eng1: { ok: true, fetched: 3, total: 3 }, eng2: { ok: false } }
    const onSubmit = await searchFor('invoice')

    expect(onSubmit).not.toHaveBeenCalled()
    expect(pickTexts()).toEqual(['invoiceApproval — Invoice approval'])
  })

  it('capped catalog, the one match is picked: its key is submitted', async () => {
    const onSubmit = await searchFor('invoice')
    fireEvent.click(screen.getByRole('button', { name: /^invoiceApproval/ }))

    expect(onSubmit.mock.calls.map((call) => call[0].processDefinitionKey)).toEqual([
      'invoiceApproval',
    ])
  })

  it('capped catalog, an exact key in the list still goes out at once', async () => {
    const onSubmit = await searchFor('payment')

    expect(onSubmit.mock.calls.map((call) => call[0].processDefinitionKey)).toEqual(['payment'])
  })

  it('several matches: the typed value can be sent as typed, trimmed', async () => {
    perEngine = COMPLETE
    const onSubmit = await searchFor(' ment ')
    expect(pickTexts()).toEqual(['payment — Card payment', 'paymentRefund — Refund'])

    fireEvent.click(asTyped('ment'))

    expect(onSubmit.mock.calls.map((call) => call[0].processDefinitionKey)).toEqual(['ment'])
  })

  it('complete catalog, one partial match: still replaced without asking', async () => {
    perEngine = COMPLETE
    const onSubmit = await searchFor('invoice')

    expect(onSubmit.mock.calls.map((call) => call[0].processDefinitionKey)).toEqual([
      'invoiceApproval',
    ])
  })
})
