// @vitest-environment jsdom
// #999: "copy for ticket" reads the latest note and the last actions on the click, copies, and shows
// the text that was copied. A browser that refuses the clipboard still leaves the text to select.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AuditEntryDto, InstanceDetail, NoteDto } from '../api/model'

vi.mock('../api/useEngines', () => ({
  useEngines: () => ({
    data: [{ id: 'engine-a', name: 'Engine A', environment: 'dev' }],
    isPending: false,
    isSuccess: true,
  }),
}))

const VITALS: InstanceDetail = {
  engineId: 'engine-a',
  processInstanceId: 'pi-1',
  startTime: '2026-07-01T10:00:00Z',
  status: 'ACTIVE',
}
vi.mock('./useInstanceQueries', async () => {
  const actual =
    await vi.importActual<typeof import('./useInstanceQueries')>('./useInstanceQueries')
  return {
    ...actual,
    useInstanceVitals: () => ({ data: VITALS, isPending: false, isError: false, error: null }),
    useInstanceDiagram: () => ({
      data: undefined,
      isPending: false,
      isError: true,
      error: new Error('not needed for this test'),
    }),
  }
})

const fetchInstanceNotes = vi.hoisted(() => vi.fn<() => Promise<NoteDto[]>>())
const fetchInstanceAudit = vi.hoisted(() => vi.fn<() => Promise<AuditEntryDto[]>>())
vi.mock('../api/queries', async () => {
  const actual = await vi.importActual<typeof import('../api/queries')>('../api/queries')
  return { ...actual, fetchInstanceNotes, fetchInstanceAudit }
})

import { InspectPage } from './InspectPage'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

function copyForTicket(writeText: (text: string) => Promise<void>) {
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/inspect/engine-a/pi-1']}>
        <Routes>
          <Route path="/inspect/:engineId/:instanceId" element={<InspectPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  // Lazy: the page itself reads neither notes nor history.
  expect(fetchInstanceNotes).not.toHaveBeenCalled()
  expect(fetchInstanceAudit).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'copy for ticket' }))
}

describe('InspectPage — copy for ticket shows what was copied (#999)', () => {
  it('copies the text with the latest note and the actions, and shows exactly that text', async () => {
    fetchInstanceNotes.mockResolvedValue([
      { author: 'rita', body: 'wait for the tax fix', ts: '2026-07-06T14:09:00Z' },
    ])
    fetchInstanceAudit.mockResolvedValue([
      { action: 'retry-job', actor: 'omar', outcome: 'ok', ts: '2026-07-06T15:05:00Z' },
    ])
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined)
    copyForTicket(writeText)

    const preview = await screen.findByRole('region', { name: 'Ticket text' })
    const copied = writeText.mock.calls[0][0]
    expect(copied).toContain(
      'Latest note: wait for the tax fix (rita, 2026-07-06T14:09:00Z)\n' +
        'Actions taken: retry-job: re-queued (omar, 2026-07-06T15:05:00Z)\n',
    )
    expect(preview.querySelector('pre')?.textContent).toBe(copied)
    expect(preview.textContent).toContain('Copied to the clipboard')

    fireEvent.click(within(preview).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('region', { name: 'Ticket text' })).toBeNull()
  })

  it('shows the text and says it was not copied when the browser refuses the clipboard', async () => {
    fetchInstanceNotes.mockResolvedValue([])
    fetchInstanceAudit.mockRejectedValue(new Error('HTTP 503'))
    copyForTicket(() => Promise.reject(new Error('denied')))

    const preview = await screen.findByRole('region', { name: 'Ticket text' })
    expect(preview.textContent).toContain('Not copied')
    expect(preview.textContent).toContain('Actions taken: could not be read')
    expect(screen.queryByRole('button', { name: 'Copied ✓' })).toBeNull()
  })
})
