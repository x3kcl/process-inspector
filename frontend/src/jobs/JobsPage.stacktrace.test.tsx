// @vitest-environment jsdom
// #922 (F-922a): the Jobs page reads a job's stack trace on demand. A row with an exception
// and a process instance gets a "Stack trace" button in the Actions column; the text is
// fetched on the click only and shown in a region under the table.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JobsPage } from './JobsPage'

const STACKTRACE = '/api/instances/{engineId}/{instanceId}/jobs/{jobId}/stacktrace'
const TRACE =
  'java.net.ConnectException: Connection refused\n\tat io.example.Charge.run(Charge.java:12)'

const ROWS = [
  {
    engineId: 'engine-a',
    jobId: 'job-1',
    processInstanceId: 'pi:1',
    exceptionMessage: 'Connection refused\n\tat io.example.Charge.run(Charge.java:12)',
  },
  // An exception but no process instance (a CMMN job): the read needs an instance.
  { engineId: 'engine-b', jobId: 'job-2', exceptionMessage: 'Case job failed' },
  // A process instance but no exception: nothing to read.
  { engineId: 'engine-b', jobId: 'job-3', processInstanceId: 'pi:3' },
]

const stacktrace = vi.fn<(init: unknown) => Promise<unknown>>()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: {
      GET: (path: string, init?: unknown) => {
        if (path === STACKTRACE) return stacktrace(init)
        const data =
          path === '/api/jobs'
            ? { lane: 'DEADLETTER', rows: ROWS, cappedEngines: [] }
            : path === '/api/engines'
              ? [{ id: 'engine-a' }, { id: 'engine-b' }]
              : {}
        return Promise.resolve({ data, error: undefined, response: { status: 200 } })
      },
    },
  }
})

beforeEach(() => {
  vi.useFakeTimers()
  stacktrace.mockResolvedValue({ data: TRACE, error: undefined, response: { status: 200 } })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  stacktrace.mockReset()
})

async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
}

async function open(url = '/jobs?lane=deadletter') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <JobsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await settle()
}

/** The body row of one job. */
function jobRow(jobId: string): HTMLElement {
  return screen.getByText(jobId, { selector: 'code' }).closest('tr') as HTMLElement
}

function traceButton(jobId = 'job-1'): HTMLElement {
  return within(jobRow(jobId)).getByRole('button', { name: 'Stack trace' })
}

function panel(): HTMLElement | null {
  return screen.queryByRole('region', { name: 'Stack trace of job job-1' })
}

describe('JobsPage stack trace', () => {
  it('offers the button only on a row with an exception and a process instance', async () => {
    await open()
    expect(traceButton().getAttribute('aria-expanded')).toBe('false')
    expect(within(jobRow('job-2')).queryByRole('button', { name: 'Stack trace' })).toBeNull()
    expect(within(jobRow('job-3')).queryByRole('button', { name: 'Stack trace' })).toBeNull()
  })

  it('reads nothing before a click', async () => {
    await open()
    expect(screen.getAllByRole('button', { name: 'Stack trace' })).toHaveLength(1)
    expect(stacktrace).not.toHaveBeenCalled()
    expect(panel()).toBeNull()
  })

  it('reads the stack trace once on click, for that engine, instance, job and the lane of the page', async () => {
    await open('/jobs?lane=deadletter')
    fireEvent.click(traceButton())
    await settle()
    expect(stacktrace).toHaveBeenCalledTimes(1)
    expect(stacktrace).toHaveBeenCalledWith({
      params: {
        path: { engineId: 'engine-a', instanceId: 'pi:1', jobId: 'job-1' },
        query: { lane: 'deadletter' },
      },
      parseAs: 'text',
    })
    expect(panel()?.querySelector('pre')?.textContent).toBe(TRACE)
    expect(traceButton().getAttribute('aria-expanded')).toBe('true')
  })

  it('sends the lane the page shows', async () => {
    await open('/jobs?lane=timer')
    fireEvent.click(traceButton())
    await settle()
    expect(stacktrace).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({ query: { lane: 'timer' } }) as unknown,
      }),
    )
  })

  it('removes the panel on Close', async () => {
    await open()
    fireEvent.click(traceButton())
    await settle()
    fireEvent.click(within(panel() as HTMLElement).getByRole('button', { name: 'Close' }))
    expect(panel()).toBeNull()
    expect(traceButton().getAttribute('aria-expanded')).toBe('false')
  })

  it('closes on a second click of the button', async () => {
    await open()
    fireEvent.click(traceButton())
    await settle()
    fireEvent.click(traceButton())
    expect(panel()).toBeNull()
  })

  it('says why there is no stack trace when the read fails', async () => {
    stacktrace.mockRejectedValue(new Error('engine-a did not answer'))
    await open()
    fireEvent.click(traceButton())
    await settle()
    expect(within(panel() as HTMLElement).getByRole('alert').textContent).toBe(
      'No stack trace: engine-a did not answer',
    )
    expect(panel()?.querySelector('pre')).toBeNull()
  })
})
