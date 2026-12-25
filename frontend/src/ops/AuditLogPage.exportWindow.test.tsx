// @vitest-environment jsdom
// #909: a window the backend would refuse never reaches it — not through Export CSV either.
import { QueryClientProvider, QueryClient } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { AuditLogPage } from './AuditLogPage'

const getMock = vi.fn().mockResolvedValue({ data: [], error: undefined, response: { status: 200 } })
vi.mock('../api/client', () => ({
  api: { GET: (...args: unknown[]) => getMock(...args) as unknown },
  ApiError: class extends Error {},
}))
vi.mock('../api/me', () => ({ useMe: () => ({ data: { username: 'k.meier' } }) }))
vi.mock('../api/meta', () => ({ useTicketUrlTemplate: () => undefined }))
const downloadMock = vi.fn().mockResolvedValue(undefined)
vi.mock('./exportCsv', () => ({
  downloadOperationsCsv: (...args: unknown[]) => downloadMock(...args) as unknown,
}))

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
  getMock.mockClear()
  downloadMock.mockClear()
})

function renderAt(url: string) {
  render(
    <MemoryRouter initialEntries={[url]}>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AuditLogPage />
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

function exportButton(): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>('button', { name: 'Export CSV' })
}

it.each(['/audit?since=yesterday', '/audit?until=soon', '/audit?since=yesterday&until=soon'])(
  'does not export a window the backend would refuse: %s',
  (url) => {
    renderAt(url)

    fireEvent.click(exportButton())

    expect(downloadMock.mock.calls).toEqual([])
    expect(exportButton().disabled).toBe(true)
  },
)

it('exports the applied filters when the window is valid', async () => {
  renderAt('/audit?actor=a.b&since=2026-08-09T10:00:00Z')
  await waitFor(() => {
    expect(getMock).toHaveBeenCalled()
  })

  expect(exportButton().disabled).toBe(false)
  fireEvent.click(exportButton())

  expect(downloadMock.mock.calls).toEqual([
    [
      {
        actor: 'a.b',
        action: '',
        ticketId: '',
        since: '2026-08-09T10:00:00Z',
        until: '',
        engineId: '',
      },
    ],
  ])
})
