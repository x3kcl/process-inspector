// @vitest-environment jsdom
// #996: a suspended instance says who suspended it (from this tool's audit log), or that this
// tool has no record of it and the engine does not keep one either.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AuditEntryDto, InstanceDetail } from '../api/model'

vi.mock('../api/useEngines', () => ({
  useEngines: () => ({
    data: [{ id: 'engine-a', name: 'Engine A', environment: 'dev' }],
    isPending: false,
    isSuccess: true,
  }),
}))

const fetchInstanceAudit = vi.fn<() => Promise<AuditEntryDto[]>>()
vi.mock('../api/queries', async () => {
  const actual = await vi.importActual<typeof import('../api/queries')>('../api/queries')
  return { ...actual, fetchInstanceAudit: () => fetchInstanceAudit() }
})

let vitalsData: InstanceDetail
vi.mock('./useInstanceQueries', async () => {
  const actual =
    await vi.importActual<typeof import('./useInstanceQueries')>('./useInstanceQueries')
  return {
    ...actual,
    useInstanceVitals: () => ({ data: vitalsData, isPending: false, isError: false, error: null }),
    useInstanceDiagram: () => ({
      data: undefined,
      isPending: false,
      isError: true,
      error: new Error('not needed for this test'),
    }),
  }
})

import { InspectPage } from './InspectPage'

afterEach(() => {
  cleanup()
  fetchInstanceAudit.mockReset()
})

const SUSPENDED: InstanceDetail = {
  engineId: 'engine-a',
  processInstanceId: 'pi-1',
  startTime: '2026-07-01T10:00:00Z',
  status: 'SUSPENDED',
}

/** Newest first, as the BFF answers. */
function row(action: string, outcome: string, actor: string): AuditEntryDto {
  return { id: `${action}-${actor}`, action, outcome, actor, ts: '2026-07-02T10:00:00Z' }
}

function renderPage(vitals: InstanceDetail) {
  vitalsData = vitals
  // Queries stay disabled unless they set `enabled` themselves, as in the sibling tests.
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
}

const text = () => document.body.textContent

describe('InspectPage — who suspended the instance (#996)', () => {
  it('names the actor of the newest suspend in the audit log', async () => {
    fetchInstanceAudit.mockResolvedValue([
      row('retry-job', 'ok', 'someone-else'),
      row('suspend', 'failed', 'refused-actor'),
      row('suspend', 'ok', 'k.meier'),
      row('activate', 'ok', 'earlier'),
    ])
    renderPage(SUSPENDED)

    await waitFor(() => {
      expect(text()).toContain('Suspended by k.meier')
    })
    expect(text()).not.toContain('no record')
  })

  it('says that this tool has no record and that the engine does not keep one', async () => {
    fetchInstanceAudit.mockResolvedValue([row('retry-job', 'ok', 'k.meier')])
    renderPage(SUSPENDED)

    await waitFor(() => {
      expect(text()).toContain('This tool has no record of suspending this instance')
    })
    expect(text()).toContain('The engine does not record who did it')
  })

  it('does not blame a suspend that was already lifted, nor deny it', async () => {
    fetchInstanceAudit.mockResolvedValue([
      row('activate', 'ok', 'a.lang'),
      row('suspend', 'ok', 'k.meier'),
    ])
    renderPage(SUSPENDED)

    await waitFor(() => {
      expect(text()).toContain('This tool last activated this instance (a.lang · ')
    })
    expect(text()).toContain('has no record of the present suspension')
    expect(text()).toContain('The engine does not record who did it')
    expect(text()).not.toContain('Suspended by')
    expect(text()).not.toContain('no record of suspending this instance')
  })

  it.each(['unknown', 'failed'])(
    'still names the suspend when the later activate ended %s',
    async (outcome) => {
      fetchInstanceAudit.mockResolvedValue([
        row('activate', outcome, 'a.lang'),
        row('suspend', 'ok', 'k.meier'),
      ])
      renderPage(SUSPENDED)

      await waitFor(() => {
        expect(text()).toContain('Suspended by k.meier')
      })
      expect(text()).not.toContain('no record')
    },
  )

  it('marks a suspend whose outcome was never confirmed', async () => {
    fetchInstanceAudit.mockResolvedValue([row('suspend', 'unknown', 'k.meier')])
    renderPage(SUSPENDED)

    await waitFor(() => {
      expect(text()).toContain('Suspended by k.meier')
    })
    expect(text()).toContain('outcome not confirmed')
  })

  it('says nothing when the audit log cannot be read', async () => {
    fetchInstanceAudit.mockRejectedValue(new Error('audit store down'))
    renderPage(SUSPENDED)

    await waitFor(() => {
      expect(fetchInstanceAudit).toHaveBeenCalledTimes(1)
    })
    expect(text()).not.toContain('no record')
  })

  it('claims nothing from a full page of audit rows that holds no suspend', async () => {
    fetchInstanceAudit.mockResolvedValue(
      Array.from({ length: 50 }, (_, i) => row('retry-job', 'ok', `actor-${String(i)}`)),
    )
    renderPage(SUSPENDED)

    await waitFor(() => {
      expect(text()).toContain('The latest 50 actions on this instance hold no suspend')
    })
    expect(text()).not.toContain('This tool has no record')
  })

  it('does not ask for the audit log of an instance that is not suspended', () => {
    renderPage({ ...SUSPENDED, status: 'ACTIVE' })

    expect(fetchInstanceAudit).not.toHaveBeenCalled()
    expect(text()).not.toContain('uspended by')
  })
})
