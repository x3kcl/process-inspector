// @vitest-environment jsdom
// #848 (P-11): a POST that never gets a response (network abort, blocked request) must not
// surface as a raw TypeError. It becomes an ActionError whose problem says the outcome is
// UNKNOWN, and useInstanceAction keeps that outcome per instance for the inline verbs so the
// page can show it. Modal verbs keep their own banner and are not recorded.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const post = vi.hoisted(() => vi.fn())
vi.mock('./client', () => ({ api: { POST: post } }))

import { actionOutcomeKey } from '../actions/ActionOutcome'
import { ActionError, dispatchInstanceAction, useInstanceAction } from './actions'

beforeEach(() => {
  post.mockReset()
})

describe('dispatchInstanceAction without a response (#848)', () => {
  it('rejects with an ActionError whose outcome is unknown, not a raw TypeError', async () => {
    post.mockRejectedValue(new TypeError('Failed to fetch'))

    const failure: unknown = await dispatchInstanceAction('engine-a', 'pi-1', 'suspend', {}).catch(
      (error: unknown) => error,
    )

    expect(failure).toBeInstanceOf(ActionError)
    const problem = (failure as ActionError).problem
    expect(problem.code).toBe('no-response')
    expect(problem.outcome).toBe('unknown')
    expect(problem.status).toBe(0)
  })

  it('still decodes a server ProblemDetail as before', async () => {
    post.mockResolvedValue({
      data: undefined,
      error: { code: 'engine-rejected', outcome: 'failed', detail: 'no such job' },
      response: { status: 409 },
    })

    const failure: unknown = await dispatchInstanceAction('engine-a', 'pi-1', 'retry-job', {
      jobId: 'job-1',
    }).catch((error: unknown) => error)

    expect((failure as ActionError).problem).toMatchObject({
      status: 409,
      code: 'engine-rejected',
      outcome: 'failed',
    })
  })
})

describe('useInstanceAction keeps the failed outcome per instance (#848)', () => {
  function setup() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children)
    const hook = renderHook(() => useInstanceAction('engine-a', 'pi-1'), { wrapper })
    return { client, hook }
  }

  it('records the unknown outcome of an inline verb, with the verb that was sent', async () => {
    post.mockRejectedValue(new TypeError('Failed to fetch'))
    const { client, hook } = setup()

    hook.result.current.mutate({ verb: 'suspend', body: {} })
    await waitFor(() => {
      expect(hook.result.current.isError).toBe(true)
    })

    expect(client.getQueryData(actionOutcomeKey('engine-a', 'pi-1'))).toMatchObject({
      kind: 'failure',
      verb: 'suspend',
      problem: { code: 'no-response', outcome: 'unknown' },
    })
  })

  it('does not record a modal verb: terminate keeps its own banner', async () => {
    post.mockRejectedValue(new TypeError('Failed to fetch'))
    const { client, hook } = setup()

    hook.result.current.mutate({ verb: 'terminate', body: { reason: 'x' } })
    await waitFor(() => {
      expect(hook.result.current.isError).toBe(true)
    })

    expect(hook.result.current.error).toBeInstanceOf(ActionError)
    expect(client.getQueryData(actionOutcomeKey('engine-a', 'pi-1'))).toBeUndefined()
  })
})
