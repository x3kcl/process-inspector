// @vitest-environment jsdom
// #909: the Ops log window is a date + time pair per bound (never hand-typed ISO), with quick
// ranges, and a bad value stays at its field instead of reaching the backend.
import { QueryClientProvider, QueryClient } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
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

function Probe() {
  return <output data-testid="search">{useLocation().search}</output>
}

function renderAt(url: string) {
  render(
    <MemoryRouter initialEntries={[url]}>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AuditLogPage />
        <Probe />
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

function urlParams(): URLSearchParams {
  return new URLSearchParams(screen.getByTestId('search').textContent)
}

function auditQueries(): unknown[] {
  return (getMock.mock.calls as [string, { params: { query: unknown } }][])
    .filter(([path]) => path === '/api/audit')
    .map(([, init]) => init.params.query)
}

/** The element must be there: an assertion, so a missing control fails as one. */
function present<T>(element: T | null): T {
  expect(element).not.toBeNull()
  return element as T
}

function field(label: string): HTMLInputElement {
  return present(screen.queryByLabelText<HTMLInputElement>(label))
}

function apply() {
  fireEvent.click(screen.getByRole('button', { name: /^Apply$/ }))
}

it('offers a date and a time input per bound and no hand-typed ISO field', async () => {
  renderAt('/audit')
  await waitFor(() => {
    expect(auditQueries()).toEqual([{ limit: 500 }])
  })

  expect(screen.queryAllByLabelText(/ISO/)).toHaveLength(0)
  expect(field('Since date').type).toBe('date')
  expect(field('Since time').type).toBe('time')
  expect(field('Until date').type).toBe('date')
  expect(field('Until time').type).toBe('time')
})

it.each([
  ['Last 1 h', '2026-07-11T11:00:00.000Z'],
  ['Last 24 h', '2026-07-10T12:00:00.000Z'],
  ['Last 7 d', '2026-07-04T12:00:00.000Z'],
])('"%s" filters from %s to open, in the request and in the URL', async (name, since) => {
  // Given: a fixed clock, a log already narrowed by actor and closed by an until
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-11T12:00:00.000Z') })
  renderAt('/audit?actor=a.b&until=2026-07-01T00%3A00%3A00Z')
  await waitFor(() => {
    expect(auditQueries()).toHaveLength(1)
  })

  // When
  const button = present(screen.queryByRole<HTMLButtonElement>('button', { name }))
  expect(button.type).toBe('button')
  fireEvent.click(button)

  // Then: since = now − range as UTC ISO, the until is gone, the other filter stays
  await waitFor(() => {
    expect(auditQueries().at(-1)).toEqual({ limit: 500, actor: 'a.b', since })
  })
  expect(urlParams().get('since')).toBe(since)
  expect(urlParams().get('until')).toBeNull()
  const local = new Date(since)
  expect(field('Since time').value).toBe(
    `${String(local.getHours()).padStart(2, '0')}:${String(local.getMinutes()).padStart(2, '0')}`,
  )
  expect(field('Until date').value).toBe('')
})

it('a bad since in the link stays at its field and never reaches the backend', async () => {
  // Given / When
  renderAt('/audit?since=yesterday')

  // Then: the message is at the field…
  await waitFor(() => {
    expect(screen.queryByText('Since is not a valid date and time')).not.toBeNull()
  })
  const message = screen.getByText('Since is not a valid date and time')
  expect(message.id).not.toBe('')
  expect(field('Since date').getAttribute('aria-invalid')).toBe('true')
  expect(field('Since date').getAttribute('aria-describedby')).toBe(message.id)
  expect(field('Since time').getAttribute('aria-describedby')).toBe(message.id)
  expect(field('Until date').getAttribute('aria-invalid')).not.toBe('true')
  // …and nothing was asked, so there is neither a backend error nor an endless "loading".
  expect(auditQueries()).toEqual([])
  expect(screen.queryByText(/Operations log unavailable/)).toBeNull()
  expect(screen.queryByText(/Loading the operations log/)).toBeNull()
})

it('an until before since is refused on Apply with the error at Until', async () => {
  // Given
  renderAt('/audit?since=2026-07-11T10%3A00%3A00Z')
  await waitFor(() => {
    expect(auditQueries()).toEqual([{ limit: 500, since: '2026-07-11T10:00:00Z' }])
  })

  // When: an until the day before
  fireEvent.change(field('Until date'), { target: { value: '2026-07-10' } })
  apply()

  // Then
  const message = present(screen.queryByText('Until must be after Since'))
  expect(field('Until date').getAttribute('aria-invalid')).toBe('true')
  expect(field('Until date').getAttribute('aria-describedby')).toBe(message.id)
  expect(field('Since date').getAttribute('aria-invalid')).not.toBe('true')
  expect(auditQueries()).toHaveLength(1)
  expect(urlParams().get('until')).toBeNull()

  // When: corrected to two days later
  fireEvent.change(field('Until date'), { target: { value: '2026-07-13' } })
  apply()

  // Then: the request carries local midnight of that day as UTC ISO, the error is gone
  await waitFor(() => {
    expect(auditQueries().at(-1)).toEqual({
      limit: 500,
      since: '2026-07-11T10:00:00Z',
      until: new Date(2026, 6, 13).toISOString(),
    })
  })
  expect(screen.queryByText('Until must be after Since')).toBeNull()
})

it('an untouched link value keeps its seconds through an Apply of another field', async () => {
  // Given
  renderAt('/audit?since=2026-08-09T10%3A00%3A07Z')
  await waitFor(() => {
    expect(auditQueries()).toHaveLength(1)
  })
  const local = new Date('2026-08-09T10:00:07Z')
  const pad = (n: number) => String(n).padStart(2, '0')
  expect(field('Since date').value).toBe(
    `${String(local.getFullYear())}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}`,
  )
  expect(field('Since time').value).toBe(`${pad(local.getHours())}:${pad(local.getMinutes())}`)

  // When
  fireEvent.change(screen.getByLabelText(/Actor/), { target: { value: 'a.b' } })
  apply()

  // Then
  await waitFor(() => {
    expect(auditQueries().at(-1)).toEqual({
      limit: 500,
      actor: 'a.b',
      since: '2026-08-09T10:00:07Z',
    })
  })
})

it('a time typed before its date is kept, refused alone, and applied once the date is there', async () => {
  // Given
  renderAt('/audit')
  await waitFor(() => {
    expect(auditQueries()).toHaveLength(1)
  })

  // When: time only
  fireEvent.change(field('Since time'), { target: { value: '09:30' } })
  apply()

  // Then
  expect(field('Since time').value).toBe('09:30')
  expect(present(screen.queryByText('Since needs a date')).id).toBe(
    field('Since date').getAttribute('aria-describedby'),
  )
  expect(auditQueries()).toHaveLength(1)

  // When: the date follows
  fireEvent.change(field('Since date'), { target: { value: '2026-07-11' } })
  apply()

  // Then: local date + time as UTC ISO
  await waitFor(() => {
    expect(auditQueries().at(-1)).toEqual({
      limit: 500,
      since: new Date(2026, 6, 11, 9, 30).toISOString(),
    })
  })
})
