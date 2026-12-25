// @vitest-environment jsdom
// #908: the Ops log keeps all six filters and the "My shift" preset in the URL, so a reload
// or a pasted link shows the same filtered log, and a link to the mounted page re-filters it.
import { QueryClientProvider, QueryClient } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { AuditLogPage } from './AuditLogPage'

const getMock = vi.fn().mockResolvedValue({ data: [], error: undefined, response: { status: 200 } })
vi.mock('../api/client', () => ({
  api: { GET: (...args: unknown[]) => getMock(...args) as unknown },
  ApiError: class extends Error {},
}))
vi.mock('../api/me', () => ({ useMe: () => ({ data: { username: 'k.meier' } }) }))
vi.mock('../api/meta', () => ({ useTicketUrlTemplate: () => undefined }))
vi.mock('./exportCsv', () => ({ downloadOperationsCsv: () => Promise.resolve() }))

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  getMock.mockClear()
})

/** Shows the router's current query string and offers a link-like navigation to `goTo`. */
function Probe({ goTo }: { goTo: string }) {
  const location = useLocation()
  const navigate = useNavigate()
  return (
    <>
      <output data-testid="search">{location.search}</output>
      <button
        type="button"
        onClick={() => {
          void navigate(goTo)
        }}
      >
        probe-navigate
      </button>
    </>
  )
}

function renderAt(url: string, goTo = '/audit') {
  render(
    <MemoryRouter initialEntries={[url]}>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AuditLogPage />
        <Probe goTo={goTo} />
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

function urlParams(): URLSearchParams {
  return new URLSearchParams(screen.getByTestId('search').textContent)
}

function lastRequestQuery(): unknown {
  const call = getMock.mock.calls.at(-1) as [string, { params: { query: unknown } }] | undefined
  return call?.[1].params.query
}

function field(label: RegExp): HTMLInputElement {
  return screen.getByLabelText<HTMLInputElement>(label)
}

it('"My shift (last 8 h)" writes the actor and the shift start into the URL', async () => {
  // Given: a fixed clock, the unfiltered log
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-11T12:00:00.000Z') })
  renderAt('/audit')
  const myShift = await screen.findByRole('button', { name: /My shift/ })

  // When
  fireEvent.click(myShift)

  // Then: the address carries exactly the preset, and the label says what "shift" means.
  await waitFor(() => {
    expect(urlParams().get('actor')).toBe('k.meier')
  })
  expect(urlParams().get('since')).toBe('2026-07-11T04:00:00.000Z')
  expect([...urlParams().keys()].sort()).toEqual(['actor', 'since'])
  expect(myShift.textContent).toBe('My shift (last 8 h)')
})

it('a link with actor, action and ticketId fills the fields and filters the request', async () => {
  // Given / When
  renderAt('/audit?actor=a.b&action=retry-job&ticketId=OPS-1')

  // Then
  await waitFor(() => {
    expect(lastRequestQuery()).toEqual({
      limit: 500,
      actor: 'a.b',
      action: 'retry-job',
      ticketId: 'OPS-1',
    })
  })
  expect(field(/Actor/).value).toBe('a.b')
  expect(field(/Action/).value).toBe('retry-job')
  expect(field(/Ticket/).value).toBe('OPS-1')
})

it('a typed actor reaches the URL on Apply, not before', async () => {
  // Given
  renderAt('/audit?engineId=engine-a')
  await waitFor(() => {
    expect(getMock).toHaveBeenCalled()
  })

  // When: typing alone
  fireEvent.change(field(/Actor/), { target: { value: 'j.doe' } })

  // Then: the draft is not in the address
  expect(urlParams().get('actor')).toBeNull()

  // When: Apply
  fireEvent.click(screen.getByRole('button', { name: /^Apply$/ }))

  // Then: it is, next to the filter that was already there
  await waitFor(() => {
    expect(urlParams().get('actor')).toBe('j.doe')
  })
  expect(urlParams().get('engineId')).toBe('engine-a')
})

it('a second link to the mounted page resets the fields and sends a new request', async () => {
  // Given: the page open on one engine and one actor
  renderAt('/audit?engineId=engine-a&actor=a.b', '/audit?engineId=engine-b')
  await waitFor(() => {
    expect(lastRequestQuery()).toEqual({ limit: 500, engineId: 'engine-a', actor: 'a.b' })
  })

  // When: a link to the same page with another filter set
  fireEvent.click(screen.getByRole('button', { name: 'probe-navigate' }))

  // Then: request and fields follow the address; the actor that is no longer in it is gone
  await waitFor(() => {
    expect(lastRequestQuery()).toEqual({ limit: 500, engineId: 'engine-b' })
  })
  expect(field(/Engine/).value).toBe('engine-b')
  expect(field(/Actor/).value).toBe('')
})
