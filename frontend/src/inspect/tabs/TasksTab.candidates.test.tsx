// @vitest-environment jsdom
// #992: the Tasks tab says who may take an open unassigned task. A failed read says so and is
// never shown as "no candidates".
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import TasksTab from './TasksTab'

type Init = { params?: { path?: Record<string, string> } } | undefined
type Reply = { data?: unknown; error?: unknown; response: { status: number } }
const get = vi.fn<(path: string, init?: Init) => Promise<Reply>>()
vi.mock('../../api/client', async () => {
  const actual = await vi.importActual<typeof import('../../api/client')>('../../api/client')
  return { ...actual, api: { GET: (path: string, init?: Init) => get(path, init) } }
})
vi.mock('../../api/me', () => ({
  useMe: () => ({ data: { username: 'vera', role: 'VIEWER' } }),
  roleOn: () => 'VIEWER',
}))
vi.mock('../../components/toast', () => ({ useToast: () => vi.fn() }))

afterEach(() => {
  cleanup()
  get.mockReset()
})

const TASKS = '/api/instances/{engineId}/{instanceId}/tasks'
const LINKS = '/api/tasks/{engineId}/{taskId}/identitylinks'
const NONE = 'No candidate user or group is set on this task.'

const ok = (data: unknown): Reply => ({ data, response: { status: 200 } })
const group = (identityId: string, type = 'candidate') => ({ family: 'groups', identityId, type })
const user = (identityId: string, type = 'candidate') => ({ family: 'users', identityId, type })

/** Serves the task list and, per task id, the identity-link reply. */
function serve(tasks: unknown[], links: Partial<Record<string, () => Reply>>) {
  get.mockImplementation((path, init) => {
    if (path === TASKS) return Promise.resolve(ok({ tasks, total: tasks.length, truncated: false }))
    if (path === LINKS) {
      const reply = links[init?.params?.path?.taskId ?? '']
      return reply
        ? Promise.resolve(reply())
        : Promise.reject(new Error(`unexpected link read ${JSON.stringify(init)}`))
    }
    return Promise.resolve(ok([]))
  })
}

function linkReads() {
  return get.mock.calls.filter(([path]) => path === LINKS).map(([, init]) => init?.params?.path)
}

async function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <TasksTab engineId="engine-a" instanceId="pi-1" />
    </QueryClientProvider>,
  )
  await screen.findByRole('table')
  return client
}

function row(name: string): HTMLElement {
  return screen.getByRole('row', { name: new RegExp(name) })
}

const OPEN = { id: 't1', name: 'Approve invoice', state: 'ACTIVE' }

describe('TasksTab candidates (#992)', () => {
  it('names the candidate groups of an open unassigned task', async () => {
    serve([OPEN], { t1: () => ok([group('finance'), group('audit')]) })
    await open()
    await waitFor(() => {
      expect(row('Approve invoice').textContent).toContain('Candidate groups: finance, audit')
    })
    expect(row('Approve invoice').textContent).not.toContain('Candidate users')
    expect(row('Approve invoice').textContent).not.toContain(NONE)
    expect(linkReads()).toEqual([{ engineId: 'engine-a', taskId: 't1' }])
  })

  it('names the candidate users, and leaves out links that are not candidates', async () => {
    serve([OPEN], {
      t1: () =>
        ok([user('fozzie'), user('gonzo'), user('owen', 'owner'), group('x', 'participant')]),
    })
    await open()
    await waitFor(() => {
      expect(row('Approve invoice').textContent).toContain('Candidate users: fozzie, gonzo')
    })
    expect(row('Approve invoice').textContent).not.toContain('owen')
    expect(row('Approve invoice').textContent).not.toContain('Candidate groups')
  })

  it('says that no candidate is set, also when only other links exist', async () => {
    serve([OPEN, { id: 't2', name: 'File invoice', state: 'ACTIVE' }], {
      t1: () => ok([]),
      t2: () => ok([user('owen', 'owner')]),
    })
    await open()
    await waitFor(() => {
      expect(within(row('Approve invoice')).queryAllByText(NONE)).toHaveLength(1)
      expect(within(row('File invoice')).queryAllByText(NONE)).toHaveLength(1)
    })
  })

  it('says that the read failed, not that no candidate is set, and reads again on Retry', async () => {
    let up = false
    serve([OPEN], {
      t1: () =>
        up
          ? ok([group('finance')])
          : { error: { detail: 'Engine did not answer' }, response: { status: 502 } },
    })
    await open()
    await waitFor(() => {
      expect(row('Approve invoice').textContent).toContain('Candidates unavailable:')
    })
    expect(row('Approve invoice').textContent).toContain('Engine did not answer')
    expect(row('Approve invoice').textContent).not.toContain(NONE)
    up = true
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry reading candidates of Approve invoice (t1)' }),
    )
    await waitFor(() => {
      expect(row('Approve invoice').textContent).toContain('Candidate groups: finance')
    })
    expect(row('Approve invoice').textContent).not.toContain('Candidates unavailable')
  })

  it('says so when a repeated read fails after an empty one', async () => {
    let up = true
    serve([OPEN], { t1: () => (up ? ok([]) : { error: {}, response: { status: 502 } }) })
    const client = await open()
    await waitFor(() => {
      expect(row('Approve invoice').textContent).toContain(NONE)
    })
    up = false
    await act(() => client.invalidateQueries({ queryKey: ['instance', 'engine-a', 'pi-1'] }))
    await waitFor(() => {
      expect(row('Approve invoice').textContent).toContain('Candidates unavailable:')
    })
    expect(row('Approve invoice').textContent).not.toContain(NONE)
  })

  it('reads the candidates again after an action on the instance', async () => {
    const links = [group('finance')]
    serve([OPEN], { t1: () => ok([...links]) })
    const client = await open()
    await waitFor(() => {
      expect(row('Approve invoice').textContent).toContain('Candidate groups: finance')
    })
    links.push(group('audit'))
    // What useInstanceAction does when a verb (Add candidate) settles.
    await act(() => client.invalidateQueries({ queryKey: ['instance', 'engine-a', 'pi-1'] }))
    await waitFor(() => {
      expect(row('Approve invoice').textContent).toContain('Candidate groups: finance, audit')
    })
  })

  it('reads links for suspended unassigned tasks, not for assigned or completed ones', async () => {
    serve(
      [
        { id: 't1', name: 'Held task', state: 'ACTIVE', assignee: 'kermit' },
        { id: 't2', name: 'Done task', state: 'COMPLETED', endTime: '2026-01-02T03:04:05Z' },
        { id: 't3', name: 'Paused task', state: 'SUSPENDED' },
      ],
      { t3: () => ok([group('finance')]) },
    )
    await open()
    await waitFor(() => {
      expect(row('Paused task').textContent).toContain('Candidate groups: finance')
    })
    expect(linkReads()).toEqual([{ engineId: 'engine-a', taskId: 't3' }])
    expect(row('Held task').textContent).not.toMatch(/candidate (users|groups?)/i)
    expect(row('Done task').textContent).not.toMatch(/candidate (users|groups?)/i)
  })
})
