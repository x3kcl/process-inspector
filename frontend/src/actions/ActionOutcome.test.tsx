// @vitest-environment jsdom
// #848 (P-11): the one outcome line for inline instance verbs. A request without a response
// reads "outcome unknown" (never "not sent") with re-check advice; a server ProblemDetail goes
// through the same line. The line shows only in the place its verb lives (header or job lanes).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'
import { ActionOutcomeLine, InstanceActionOutcome, actionOutcomeKey } from './ActionOutcome'
import type { ActionProblem } from './problem'

afterEach(cleanup)

const NO_RESPONSE: ActionProblem = {
  status: 0,
  code: 'no-response',
  title: 'No response',
  detail: 'Failed to fetch',
  outcome: 'unknown',
}

const ENGINE_REJECTED: ActionProblem = {
  status: 409,
  code: 'engine-rejected',
  title: 'Engine rejected',
  detail: '',
  outcome: 'failed',
  engineBody: 'job is locked',
  requestId: 'req-77',
}

describe('ActionOutcomeLine — failures (#848)', () => {
  it('words a request without a response as outcome unknown, with re-check advice', () => {
    render(
      <MemoryRouter>
        <ActionOutcomeLine outcome={{ kind: 'failure', verb: 'suspend', problem: NO_RESPONSE }} />
      </MemoryRouter>,
    )

    const text = screen.queryByRole('alert')?.textContent ?? ''
    expect(text).toMatch(/outcome is unknown/i)
    expect(text).toMatch(/re-check/i)
    expect(text).not.toMatch(/not sent/i)
  })

  it('renders a server ProblemDetail through the same line, request id included', () => {
    render(
      <MemoryRouter>
        <ActionOutcomeLine
          outcome={{ kind: 'failure', verb: 'retry-job', problem: ENGINE_REJECTED }}
        />
      </MemoryRouter>,
    )

    const text = screen.queryByRole('alert')?.textContent ?? ''
    expect(text).toContain('Engine said: job is locked')
    expect(text).toContain('Quote request ID req-77 to support.')
  })
})

describe('InstanceActionOutcome — reads the per-instance store (#848)', () => {
  function renderAt(scope: 'instance' | 'job', verb: string | undefined) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    if (verb !== undefined) {
      client.setQueryData(actionOutcomeKey('engine-a', 'pi-1'), {
        kind: 'failure',
        verb,
        problem: NO_RESPONSE,
      })
    }
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <InstanceActionOutcome engineId="engine-a" instanceId="pi-1" scope={scope} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }

  it('shows a suspend outcome next to the header verbs', () => {
    renderAt('instance', 'suspend')
    expect(screen.queryByRole('alert')?.textContent ?? '').toMatch(/outcome is unknown/i)
  })

  it('shows a retry-job outcome above the job lanes', () => {
    renderAt('job', 'retry-job')
    expect(screen.queryByRole('alert')?.textContent ?? '').toMatch(/outcome is unknown/i)
  })

  it('keeps a job outcome out of the header and renders nothing without an outcome', () => {
    renderAt('instance', 'retry-job')
    expect(screen.queryByRole('alert')).toBeNull()
    cleanup()
    renderAt('job', undefined)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
