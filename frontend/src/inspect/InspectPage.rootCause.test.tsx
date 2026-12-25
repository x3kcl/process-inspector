// @vitest-environment jsdom
// #961: the "why stuck" banner leads with the error class and shows the deepest cause when
// the backend sends them (#960), and "copy for ticket" carries class, cause and the failing
// activity. Without the two fields the banner and the ticket are as before.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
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
import { buildTicketText } from './ticket'

afterEach(cleanup)

function renderBanner(whyStuck: InstanceDetail['whyStuck']): HTMLElement {
  vitalsData = {
    engineId: 'engine-a',
    processInstanceId: 'pi-1',
    startTime: '2026-07-01T10:00:00Z',
    status: 'FAILED',
    whyStuck,
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  render(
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
  return screen.getByRole('alert')
}

const FIRST_LINE = 'Error while evaluating expression: ${amount % divisor}'
const ROOT_CAUSE = 'java.lang.ArithmeticException: / by zero'

/** The text of every paragraph of the banner, in order. */
const paragraphs = (banner: HTMLElement) =>
  Array.from(banner.querySelectorAll('p')).map((p) => p.textContent)

describe('InspectPage — the why-stuck banner names the root cause (#961)', () => {
  it('leads with the error class as its own element and prints the deepest cause', () => {
    const banner = renderBanner({
      deadLetterJobs: 1,
      exceptionFirstLine: FIRST_LINE,
      exceptionClass: 'ArithmeticException',
      rootCause: ROOT_CAUSE,
      failingActivityId: 'calcTask',
    })

    const errorClass = within(banner).getByText('ArithmeticException')
    const message = within(banner).getByText(FIRST_LINE)
    expect(
      errorClass.compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(paragraphs(banner).slice(0, 2)).toEqual([
      `ArithmeticException ${FIRST_LINE}`,
      `Caused by: ${ROOT_CAUSE}`,
    ])
  })

  it('is exactly as before without the two fields: headline only, no cause line', () => {
    const banner = renderBanner({ deadLetterJobs: 1, exceptionFirstLine: FIRST_LINE })

    expect(paragraphs(banner)[0]).toBe(FIRST_LINE)
    expect(banner.textContent).not.toContain('Caused by')
  })

  it('treats the null Jackson sends like an absent field', () => {
    const banner = renderBanner({
      deadLetterJobs: 1,
      exceptionFirstLine: FIRST_LINE,
      exceptionClass: null,
      rootCause: null,
    } as unknown as InstanceDetail['whyStuck'])

    expect(paragraphs(banner)[0]).toBe(FIRST_LINE)
    expect(banner.textContent).not.toContain('Caused by')
  })

  it('does not print the cause twice when it equals the first line', () => {
    const banner = renderBanner({
      deadLetterJobs: 1,
      exceptionFirstLine: ROOT_CAUSE,
      exceptionClass: 'ArithmeticException',
      rootCause: ROOT_CAUSE,
    })

    expect(paragraphs(banner)[0]).toBe(`ArithmeticException ${ROOT_CAUSE}`)
    expect(banner.textContent).not.toContain('Caused by')
  })

  it('does not print a cause that is only the class in front of the first line', () => {
    // A one-level failure: the job row carries the bare message, the trace head adds the class.
    const banner = renderBanner({
      deadLetterJobs: 1,
      exceptionFirstLine: 'billing.internal',
      exceptionClass: 'UnknownHostException',
      rootCause: 'java.net.UnknownHostException: billing.internal',
    })

    expect(paragraphs(banner)[0]).toBe('UnknownHostException billing.internal')
    expect(banner.textContent).not.toContain('Caused by')
  })
})

describe('buildTicketText — the ticket names class, cause and failing activity (#961)', () => {
  const vitals: InstanceDetail = {
    status: 'FAILED',
    whyStuck: {
      exceptionFirstLine: FIRST_LINE,
      exceptionClass: 'ArithmeticException',
      rootCause: ROOT_CAUSE,
      failingActivityId: 'calcTask',
      failureTime: '2026-07-06T14:32:11Z',
    },
  }

  it('adds the three lines around the exception line', () => {
    expect(buildTicketText(vitals, 'e:1', 'https://x/inspect/e/1').split('\n')).toEqual([
      'Instance: e:1',
      'Status: FAILED',
      'Error class: ArithmeticException',
      `Exception: ${FIRST_LINE}`,
      `Caused by: ${ROOT_CAUSE}`,
      'Failing activity: calcTask',
      'Last failure: 2026-07-06T14:32:11Z',
      'Link: https://x/inspect/e/1',
    ])
  })

  it('leaves the cause line out when it repeats the exception line', () => {
    const text = buildTicketText(
      { whyStuck: { ...vitals.whyStuck, exceptionFirstLine: ROOT_CAUSE } },
      'e:1',
      'l',
    )

    expect(text.split('\n')).toEqual([
      'Instance: e:1',
      'Error class: ArithmeticException',
      `Exception: ${ROOT_CAUSE}`,
      'Failing activity: calcTask',
      'Last failure: 2026-07-06T14:32:11Z',
      'Link: l',
    ])
  })
})
