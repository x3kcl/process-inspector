// @vitest-environment jsdom
// #936 (P-48): the "Compare with a sibling" button in the why-stuck banner no longer dead-ends.
// When the nearest-sibling lookup answered found=false, the button is disabled with a visible
// reason and the banner offers two searches for other runs. Only that explicit answer greys it:
// a pending or failed lookup leaves the button enabled (never a false negative, siblingState.ts).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InstanceDetail, NearestSiblingResponse } from '../api/model'
import { encodeSearch } from '../search/urlState'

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

const NEAREST_KEY = ['instance', 'engine-a', 'pi-1', 'nearest-sibling']
const REASON = 'No completed run of this definition version to compare with'

/** No query fetches; `seed` puts the nearest-sibling answer (or failure) in the cache. */
function renderPage(seed?: (client: QueryClient) => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  seed?.(client)
  vitalsData = {
    engineId: 'engine-a',
    processInstanceId: 'pi-1',
    startTime: '2026-07-01T10:00:00Z',
    status: 'FAILED',
    definitionKey: 'orderFlow',
    whyStuck: { deadLetterJobs: 1, exceptionFirstLine: 'boom', failingActivityId: 'callBilling' },
  }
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

const answer = (data: NearestSiblingResponse) => (client: QueryClient) => {
  client.setQueryData(NEAREST_KEY, data)
}
const banner = () => screen.getByRole('alert')
const cta = () =>
  within(banner()).getByRole<HTMLButtonElement>('button', { name: /Compare with a sibling/ })
const searchHref = (status: 'COMPLETED' | 'ACTIVE') =>
  `/search?${encodeSearch({
    engineIds: ['engine-a'],
    processDefinitionKey: 'orderFlow',
    statuses: [status],
  }).toString()}`

describe('InspectPage — the compare button when no completed sibling exists (#936)', () => {
  it('found=false: the button is disabled and described by the reason', () => {
    renderPage(answer({ found: false, processDefinitionKey: 'orderFlow', candidatesScanned: 0 }))

    expect(cta().disabled).toBe(true)
    const describedBy = cta().getAttribute('aria-describedby') ?? ''
    expect(describedBy).not.toBe('')
    expect(document.getElementById(describedBy)?.textContent).toContain(REASON)
    expect(within(banner()).getByText(REASON, { exact: false })).toBeTruthy()
  })

  it('found=false: the banner links the completed runs of any version and the active runs', () => {
    renderPage(answer({ found: false, processDefinitionKey: 'orderFlow', candidatesScanned: 0 }))

    expect(
      within(banner())
        .getByRole('link', { name: 'Completed runs of any version' })
        .getAttribute('href'),
    ).toBe(searchHref('COMPLETED'))
    expect(
      within(banner())
        .getByRole('link', { name: 'Active runs of this definition' })
        .getAttribute('href'),
    ).toBe(searchHref('ACTIVE'))
  })

  it('found=true: the button is enabled, no reason and no links', () => {
    renderPage(
      answer({
        found: true,
        processDefinitionKey: 'orderFlow',
        sibling: { processInstanceId: 'good-1' },
      }),
    )

    expect(cta().disabled).toBe(false)
    expect(cta().hasAttribute('aria-describedby')).toBe(false)
    expect(within(banner()).queryByText(REASON, { exact: false })).toBeNull()
    expect(within(banner()).queryAllByRole('link')).toEqual([])
  })

  it('a pending lookup leaves the button enabled', () => {
    renderPage()

    expect(cta().disabled).toBe(false)
    expect(within(banner()).queryByText(REASON, { exact: false })).toBeNull()
    expect(within(banner()).queryAllByRole('link')).toEqual([])
  })

  it('a failed lookup leaves the button enabled: a failure is not "no sibling"', () => {
    renderPage((client) => {
      client
        .getQueryCache()
        .build(client, { queryKey: NEAREST_KEY })
        .setState({ status: 'error', error: new Error('engine down'), fetchStatus: 'idle' })
    })

    expect(cta().disabled).toBe(false)
    expect(within(banner()).queryByText(REASON, { exact: false })).toBeNull()
    expect(within(banner()).queryAllByRole('link')).toEqual([])
  })

  it('an answer without the found flag leaves the button enabled', () => {
    renderPage(answer({ candidatesScanned: 0 }))

    expect(cta().disabled).toBe(false)
    expect(within(banner()).queryAllByRole('link')).toEqual([])
  })
})
