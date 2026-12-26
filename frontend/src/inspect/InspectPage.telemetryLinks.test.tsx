// @vitest-environment jsdom
// #976: the vitals header links to the logs and, separately, to the traces of the instance. Each
// link exists only when the engine has that template.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InstanceDetail } from '../api/model'

vi.mock('../api/useEngines', () => ({
  useEngines: () => ({
    data: [{ id: 'engine-a', name: 'Engine A', environment: 'dev' }],
    isPending: false,
    isSuccess: true,
  }),
}))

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

afterEach(cleanup)

const BASE: InstanceDetail = {
  engineId: 'engine-a',
  processInstanceId: 'pi-1',
  startTime: '2026-07-01T10:00:00Z',
}
function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/inspect/engine-a/pi-1']}>
        <main>
          <Routes>
            <Route path="/inspect/:engineId/:instanceId" element={<InspectPage />} />
          </Routes>
        </main>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const link = (name: string) => screen.queryByRole('link', { name })?.getAttribute('href') ?? null

describe('InspectPage — log and trace links (#976)', () => {
  it('shows both links when the engine has both templates', () => {
    vitalsData = {
      ...BASE,
      telemetryUrl: 'https://logs.example/?q=pi-1',
      traceUrl: 'https://traces.example/?q=pi-1',
    }
    renderPage()

    expect(link('open logs ↗')).toBe('https://logs.example/?q=pi-1')
    expect(link('open traces ↗')).toBe('https://traces.example/?q=pi-1')
    const traces = screen.getByRole('link', { name: 'open traces ↗' })
    expect(traces.getAttribute('target')).toBe('_blank')
    expect(traces.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it('shows only the link that has a template', () => {
    vitalsData = { ...BASE, traceUrl: 'https://traces.example/?q=pi-1' }
    renderPage()

    expect(link('open traces ↗')).toBe('https://traces.example/?q=pi-1')
    expect(link('open logs ↗')).toBeNull()
  })

  it('shows neither link without a template', () => {
    vitalsData = BASE
    renderPage()

    expect(link('open logs ↗')).toBeNull()
    expect(link('open traces ↗')).toBeNull()
  })
})
