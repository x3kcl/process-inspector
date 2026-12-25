// @vitest-environment jsdom
// #922 (F-922b): the Jobs page offers Retry job on the dead-letter lane and Fire timer now
// on the timer lane, per row, through the existing instance action door
// (POST /api/instances/{engineId}/{instanceId}/actions/{verb}). Both are tier-0 verbs: no
// reason field, as on the instance page. A caller who may not act sees the control greyed
// with the reason, never hidden.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JobRowActions } from './JobRowActions'

const DOOR = '/api/instances/{engineId}/{instanceId}/actions/{verb}'

let me: unknown
let engines: unknown[]
const post = vi.fn<(path: string, init: unknown) => Promise<unknown>>()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: {
      GET: (path: string) =>
        Promise.resolve({
          data: path === '/api/me' ? me : path === '/api/engines' ? engines : {},
          error: undefined,
          response: { status: 200 },
        }),
      POST: (path: string, init: unknown) => post(path, init),
    },
  }
})
const toast = vi.fn<(input: unknown) => void>()
vi.mock('../components/toast', () => ({ useToast: () => toast }))

const ROW = { engineId: 'engine-a', jobId: 'job-1', processInstanceId: 'pi:1' }

function user(role: string) {
  return { username: 'rita', role: 'VIEWER', engineRoles: { 'engine-a': role } }
}

beforeEach(() => {
  me = user('RESPONDER')
  engines = [{ id: 'engine-a', environment: 'dev', mode: 'read-write' }]
  post.mockResolvedValue({
    data: { deltaStatement: 'Job job-1 moved to the executable queue' },
    error: undefined,
    response: { status: 200 },
  })
})

afterEach(() => {
  cleanup()
  post.mockReset()
  toast.mockReset()
})

let invalidate: ReturnType<typeof vi.spyOn>

function show(lane: string, row: Record<string, unknown> = ROW) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  invalidate = vi.spyOn(client, 'invalidateQueries')
  render(
    <QueryClientProvider client={client}>
      <JobRowActions row={row} lane={lane} />
    </QueryClientProvider>,
  )
}

/** The verb button, once the engine is known and nothing greys it. */
async function enabledButton(name: string): Promise<HTMLButtonElement> {
  const button = await screen.findByRole<HTMLButtonElement>('button', { name })
  await waitFor(() => {
    expect(button.disabled).toBe(false)
  })
  return button
}

/** The visible reason of a greyed verb, with the button it belongs to. */
async function greyed(name: string) {
  const note = await screen.findByRole('note')
  const button = screen.getByRole<HTMLButtonElement>('button', { name })
  expect(button.disabled).toBe(true)
  return { note, button }
}

/** Lets the engine list and the caller's role arrive. */
async function loaded() {
  await new Promise((resolve) => setTimeout(resolve, 20))
}

describe('JobRowActions', () => {
  it('retries a dead-letter job through the instance action door and re-reads the list', async () => {
    show('deadletter')
    fireEvent.click(await enabledButton('Retry job'))
    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['jobs'] })
    })
    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith(DOOR, {
      params: { path: { engineId: 'engine-a', instanceId: 'pi:1', verb: 'retry-job' } },
      body: { jobId: 'job-1' },
    })
    expect(toast).toHaveBeenCalledWith({
      kind: 'success',
      text: 'Job job-1 moved to the executable queue',
      auditPath: '/inspect/engine-a/pi%3A1?tab=audit',
    })
  })

  it('fires a timer job through the same door', async () => {
    show('timer')
    fireEvent.click(await enabledButton('Fire timer now'))
    await waitFor(() => {
      expect(post).toHaveBeenCalledWith(DOOR, {
        params: { path: { engineId: 'engine-a', instanceId: 'pi:1', verb: 'trigger-timer' } },
        body: { jobId: 'job-1' },
      })
    })
    expect(screen.queryByRole('button', { name: 'Retry job' })).toBeNull()
  })

  it('asks a second time on a prod engine before it sends', async () => {
    engines = [{ id: 'engine-a', environment: 'prod', mode: 'read-write' }]
    show('deadletter')
    fireEvent.click(await enabledButton('Retry job'))
    expect(post).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole('button', { name: 'Retry job job-1 on engine-a?' }))
    await waitFor(() => {
      expect(post).toHaveBeenCalledTimes(1)
    })
  })

  it('greys the verb for a VIEWER and says which role it needs', async () => {
    me = user('VIEWER')
    show('deadletter')
    const { note, button } = await greyed('Retry job')
    expect(note.textContent).toContain('Requires RESPONDER — you are VIEWER')
    fireEvent.click(button)
    expect(post).not.toHaveBeenCalled()
  })

  it('greys the verb on a read-only engine', async () => {
    engines = [{ id: 'engine-a', environment: 'dev', mode: 'read-only' }]
    show('timer')
    const { note } = await greyed('Fire timer now')
    expect(note.textContent).toContain('Blocked: engine is read-only')
  })

  it('greys the verb on a job without a process instance', async () => {
    show('deadletter', { engineId: 'engine-a', jobId: 'job-9' })
    const { note } = await greyed('Retry job')
    expect(note.textContent).toContain('Blocked: no process instance')
  })

  it('ties each greyed control to its own reason, so two rows do not share an id', async () => {
    me = user('VIEWER')
    show('deadletter')
    const { note, button } = await greyed('Retry job')
    expect(button.getAttribute('aria-describedby')).toBe('job-action-hint-engine-a-job-1')
    expect(note.id).toBe('job-action-hint-engine-a-job-1')
  })

  it.each(['executable', 'suspended', 'history'])('offers no verb on the %s lane', async (lane) => {
    show(lane)
    await loaded()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByRole('note')).toBeNull()
  })

  it('shows the refusal of the action door and re-reads the list', async () => {
    post.mockResolvedValue({
      data: undefined,
      error: {
        code: 'engine-rejected',
        title: 'Engine rejected',
        detail: 'rejected',
        outcome: 'refused',
        engineBody: 'Cannot retry a job of a suspended process instance',
      },
      response: { status: 409 },
    })
    show('deadletter')
    fireEvent.click(await enabledButton('Retry job'))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(
      'The engine rejected the action — nothing happened. Engine said: Cannot retry a job of a suspended process instance',
    )
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['jobs'] })
    expect(toast).not.toHaveBeenCalled()
  })
})
