// @vitest-environment jsdom
// #851 (P-20b): the opened "Show as cURL" body must not sit inside the Actions cell, where it
// widens the column and pushes Delete off the card. It goes into a full-width row under the
// job row, like the stacktrace; the toggle stays with the other actions. (Structure only:
// jsdom cannot measure layout.)
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InstanceJobs } from '../../api/model'

const CURL = "curl -X POST 'http://localhost/api/instances/engine-a/pi-1/actions/retry-job'"

vi.mock('../useInstanceQueries', () => ({
  useInstanceJobs: () => ({
    data: {
      deadLetter: [{ id: 'job-1', elementId: 'callBilling', retries: 0, exceptionMessage: 'boom' }],
      executable: [],
      timer: [],
      suspended: [],
    } satisfies InstanceJobs,
    isPending: false,
    isError: false,
  }),
  useInstanceExternalWorkerJobs: () => ({ data: [], isPending: false, isError: false }),
}))
vi.mock('../../api/useEngines', () => ({
  useEngines: () => ({ data: [{ id: 'engine-a', name: 'Engine A', environment: 'dev' }] }),
}))
vi.mock('../../api/me', () => ({
  useMe: () => ({ data: { role: 'ADMIN' } }),
  roleOn: () => 'ADMIN',
}))
vi.mock('../../api/actions', () => ({
  fetchActionCurl: vi.fn(() =>
    Promise.resolve({
      curl: "curl -X POST 'http://localhost/api/instances/engine-a/pi-1/actions/retry-job'",
    }),
  ),
  useInstanceAction: () => ({ mutate: vi.fn(), isPending: false, reset: vi.fn(), error: null }),
}))

import ErrorsJobsTab from './ErrorsJobsTab'

afterEach(cleanup)

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ErrorsJobsTab engineId="engine-a" instanceId="pi-1" />
    </QueryClientProvider>,
  )
}

describe('ErrorsJobsTab — cURL preview in its own row (#851)', () => {
  it('renders the opened cURL in a full-width row right under the job row', async () => {
    renderTab()
    const jobRow = screen.getByText('job-1').closest('tr')

    fireEvent.click(screen.getByRole('button', { name: 'Show as cURL' }))
    const pre = (await screen.findByText(CURL)).closest('pre.curl-block')

    expect(pre?.closest('td.job-actions') ?? null).toBeNull()
    const cell = pre?.closest('td')
    expect(cell?.colSpan).toBe(7)
    expect(cell?.parentElement?.className).toBe('ledger-expansion')
    expect(jobRow?.nextElementSibling).toBe(cell?.parentElement)
    // The copy button travels with the command.
    expect(cell?.querySelector('.curl-preview-head button')).not.toBeNull()
  })

  it('keeps the toggle with the other actions, and removes the row again on hide', async () => {
    renderTab()
    expect(document.querySelector('tr.ledger-expansion')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Show as cURL' }))
    await screen.findByText(CURL)

    const hide = screen.getByRole('button', { name: 'Hide cURL' })
    expect(hide.closest('td.job-actions')).not.toBeNull()
    expect(hide.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: 'Delete' }).closest('td.job-actions')).not.toBeNull()

    fireEvent.click(hide)
    expect(screen.queryByText(CURL)).toBeNull()
    expect(document.querySelector('tr.ledger-expansion')).toBeNull()
  })

  it('lays the actions out in an inner wrapper, so the cell itself stays a table cell', () => {
    renderTab()
    const wrapper = screen.getByRole('button', { name: 'Delete' }).closest('.job-actions-row')
    expect(wrapper?.parentElement?.tagName).toBe('TD')
    expect(wrapper?.parentElement?.className).toBe('job-actions')
  })
})
