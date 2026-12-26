// @vitest-environment jsdom
// #981: bulk retry on the dead-letter lane. Ticked jobs go through the existing bulk door
// (POST /api/bulk, verb retry-job) with their job ids, so audit, role tier, guards and the
// per-item report are the ones of every bulk action. The selection holds listed rows only.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JobsPage } from './JobsPage'

let me: unknown
let engines: unknown[]
let rows: Record<string, unknown>[]
const post = vi.fn<(path: string, init: unknown) => Promise<unknown>>()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: {
      GET: (path: string) =>
        Promise.resolve({
          data:
            path === '/api/jobs'
              ? { lane: 'DEADLETTER', rows, cappedEngines: [] }
              : path === '/api/me'
                ? me
                : path === '/api/engines'
                  ? engines
                  : {},
          error: undefined,
          response: { status: 200 },
        }),
      POST: (path: string, init: unknown) => post(path, init),
    },
  }
})
const toast = vi.fn<(input: { kind: string; text: string }) => void>()
vi.mock('../components/toast', () => ({ useToast: () => toast }))
const focusJob = vi.fn<(id: string) => void>()
vi.mock('../ops/drawerState', () => ({ useOpsDrawer: () => ({ focusJob }) }))

const J1 = { engineId: 'engine-a', jobId: 'job-1', processInstanceId: 'pi:1' }
const J2 = { engineId: 'engine-a', jobId: 'job-2', processInstanceId: 'pi:1' }
const J3 = { engineId: 'engine-b', jobId: 'job-3', processInstanceId: 'pi:3' }
const CASE_JOB = { engineId: 'engine-b', jobId: 'job-4' }

beforeEach(() => {
  vi.useFakeTimers()
  me = {
    username: 'rita',
    role: 'VIEWER',
    engineRoles: { 'engine-a': 'RESPONDER', 'engine-b': 'RESPONDER' },
  }
  engines = [
    { id: 'engine-a', environment: 'dev', mode: 'read-write' },
    { id: 'engine-b', environment: 'dev', mode: 'read-write' },
  ]
  rows = [J1, J2, J3, CASE_JOB]
  post.mockResolvedValue({
    data: { id: 'b1b1b1b1-0000', totalItems: 2 },
    error: undefined,
    response: { status: 200 },
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  post.mockReset()
  toast.mockReset()
  focusJob.mockReset()
})

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

let client: QueryClient
async function open(url = '/jobs?lane=deadletter') {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <JobsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await advance(0)
}

function headers(): string[] {
  return screen.getAllByRole('columnheader').map((th) => th.textContent)
}

function tick(jobId: string) {
  fireEvent.click(box(jobId))
}

function box(jobId: string): HTMLInputElement {
  return screen.getByRole('checkbox', { name: `Select job ${jobId}` })
}

/** The bulk bar text, or null while nothing is ticked. */
function bar(): string | null {
  return screen.queryByRole('toolbar', { name: 'bulk actions' })?.textContent ?? null
}

function retryButton(): HTMLButtonElement {
  return within(screen.getByRole('toolbar', { name: 'bulk actions' })).getByRole('button', {
    name: 'Retry selected jobs',
  })
}

describe('JobsPage bulk retry', () => {
  it('offers the selection on the dead-letter lane only', async () => {
    await open()
    expect(headers()).toContain('Select')
    expect(bar()).toBeNull()
    cleanup()
    await open('/jobs?lane=timer')
    expect(headers()).not.toContain('Select')
  })

  it('sends the ticked jobs through the bulk door with one reason and opens the report', async () => {
    await open()
    expect(headers()).toContain('Select')
    tick('job-1')
    tick('job-3')
    expect(bar()).toContain('2 selected')
    fireEvent.click(retryButton())

    const dialog = within(screen.getByRole('dialog'))
    expect(screen.getByRole('dialog').textContent).toContain(
      '2 jobs across 2 engines: engine-a (1) · engine-b (1)',
    )
    const submit = dialog.getByRole<HTMLButtonElement>('button', { name: 'Retry 2 jobs' })
    const reason = dialog.getByRole('textbox', { name: /^Why are you doing this/ })
    fireEvent.change(reason, { target: { value: '123456789' } })
    expect(submit.disabled).toBe(true)
    fireEvent.change(reason, { target: { value: ' card service is back ' } })
    expect(submit.disabled).toBe(false)
    fireEvent.click(submit)
    await advance(0)

    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith('/api/bulk', {
      body: {
        verb: 'retry-job',
        reason: 'card service is back',
        items: [
          { engineId: 'engine-a', instanceId: 'pi:1', jobId: 'job-1' },
          { engineId: 'engine-b', instanceId: 'pi:3', jobId: 'job-3' },
        ],
      },
    })
    expect(focusJob).toHaveBeenCalledWith('b1b1b1b1-0000')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(bar()).toBeNull()
  })

  it('selects all listed jobs that belong to a process instance, and clears them', async () => {
    await open()
    expect(headers()).toContain('Select')
    fireEvent.click(screen.getByRole('button', { name: 'Select all shown jobs' }))
    expect(bar()).toContain('3 selected')
    expect(box('job-4').disabled).toBe(true)
    expect(box('job-4').checked).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }))
    expect(bar()).toBeNull()
  })

  it('drops a ticked job that left the list, and the whole selection when a filter changes', async () => {
    await open()
    expect(headers()).toContain('Select')
    tick('job-1')
    tick('job-2')
    rows = [J2, J3]
    await act(() => client.invalidateQueries({ queryKey: ['jobs'] }))
    await advance(0)
    expect(bar()).toContain('1 selected')

    fireEvent.click(screen.getByRole('checkbox', { name: 'With exception' }))
    await advance(0)
    expect(bar()).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: 'With exception' }))
    await advance(0)
    expect(bar()).toBeNull()
  })

  it('greys the bulk retry with the reason when one engine does not allow it', async () => {
    me = {
      username: 'rita',
      role: 'VIEWER',
      engineRoles: { 'engine-a': 'RESPONDER', 'engine-b': 'VIEWER' },
    }
    await open()
    expect(headers()).toContain('Select')
    tick('job-1')
    expect(retryButton().disabled).toBe(false)
    tick('job-3')
    expect(retryButton().disabled).toBe(true)
    expect(within(screen.getByRole('toolbar')).getByRole('note').textContent).toContain(
      'Requires RESPONDER',
    )
  })

  it('refuses more jobs than one bulk job takes', async () => {
    rows = Array.from({ length: 201 }, (_, index) => ({ ...J1, jobId: `j${String(index)}` }))
    await open()
    expect(headers()).toContain('Select')
    fireEvent.click(screen.getByRole('button', { name: 'Select all shown jobs' }))
    expect(bar()).toContain('201 selected')
    expect(retryButton().disabled).toBe(true)
    tick('j0')
    expect(bar()).toContain('200 selected')
    expect(retryButton().disabled).toBe(false)
  })

  it('shows a refused submit in the dialog and keeps the selection', async () => {
    post.mockResolvedValue({
      data: undefined,
      error: { code: 'bulk-cap-exceeded', detail: 'Narrow the selection. Nothing happened.' },
      response: { status: 400 },
    })
    await open()
    expect(headers()).toContain('Select')
    tick('job-1')
    fireEvent.click(retryButton())
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.change(dialog.getByRole('textbox', { name: /^Why are you doing this/ }), {
      target: { value: 'card service is back' },
    })
    fireEvent.click(dialog.getByRole('button', { name: 'Retry 1 job' }))
    await advance(0)
    expect(dialog.getByRole('alert').textContent).toContain('Nothing happened.')
    expect(bar()).toContain('1 selected')
    expect(post).toHaveBeenCalledTimes(1)
  })
})
