// @vitest-environment jsdom
// #992: the task browser shows who may take an unassigned task, on demand per row. Nothing is
// read before the button is pressed; a failed read says so and is never "no candidates".
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TaskBrowsePage } from './TaskBrowsePage'

type Init = { params?: { path?: Record<string, string> } } | undefined
type Reply = { data?: unknown; error?: unknown; response: { status: number } }
const get = vi.fn<(path: string, init?: Init) => Promise<Reply>>()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return { ...actual, api: { GET: (path: string, init?: Init) => get(path, init) } }
})
vi.mock('../components/toast', () => ({ useToast: () => vi.fn() }))

afterEach(() => {
  cleanup()
  get.mockReset()
})

const LINKS = '/api/tasks/{engineId}/{taskId}/identitylinks'
const NONE = 'No candidate user or group is set on this task.'
const ROWS = [
  { engineId: 'engine-a', taskId: 't1', name: 'Approve order', assignee: 'kermit' },
  { engineId: 'engine-b', taskId: 't2', name: 'Check stock' },
  { engineId: 'engine-a', taskId: 't3', name: 'Bill customer' },
]

const ok = (data: unknown): Reply => ({ data, response: { status: 200 } })

async function open(links: () => Reply) {
  get.mockImplementation((path) =>
    Promise.resolve(path === LINKS ? links() : ok({ rows: ROWS, cappedEngines: [] })),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/task-browser']}>
        <TaskBrowsePage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await screen.findByRole('checkbox', { name: 'Select t2' })
}

function linkReads() {
  return get.mock.calls.filter(([path]) => path === LINKS).map(([, init]) => init?.params?.path)
}

function toggles() {
  return screen.queryAllByRole('button', { name: /^Candidates of / })
}

/** Presses the Candidates button of 'Check stock' and returns it. */
function press(): HTMLElement {
  expect(toggles()).toHaveLength(2)
  const button = screen.getByRole('button', { name: 'Candidates of Check stock (t2)' })
  fireEvent.click(button)
  return button
}

/** The live region that announces the result. */
function region(): string {
  return screen.queryByRole('status')?.textContent ?? ''
}

describe('TaskBrowsePage candidates (#992)', () => {
  it('offers the button on unassigned rows only and reads nothing before it is pressed', async () => {
    await open(() => ok([]))
    expect(toggles().map((button) => button.getAttribute('aria-label'))).toEqual([
      'Candidates of Check stock (t2)',
      'Candidates of Bill customer (t3)',
    ])
    expect(toggles().map((button) => button.getAttribute('aria-expanded'))).toEqual([
      'false',
      'false',
    ])
    expect(linkReads()).toEqual([])
  })

  it('reads the pressed row only, names its groups and users, and hides them again', async () => {
    await open(() =>
      ok([
        { family: 'groups', identityId: 'finance', type: 'candidate' },
        { family: 'users', identityId: 'fozzie', type: 'candidate' },
        { family: 'users', identityId: 'owen', type: 'owner' },
      ]),
    )
    const button = press()
    expect(button.getAttribute('aria-expanded')).toBe('true')
    await waitFor(() => {
      expect(region()).toContain('Candidate groups: finance')
    })
    expect(region()).toContain('Candidate users: fozzie')
    expect(region()).not.toContain('owen')
    expect(document.getElementById(button.getAttribute('aria-controls') ?? '')?.textContent).toBe(
      region(),
    )
    expect(linkReads()).toEqual([{ engineId: 'engine-b', taskId: 't2' }])
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText(/Candidate groups:/)).toBeNull()
  })

  it('says that no candidate is set', async () => {
    await open(() => ok([]))
    press()
    await waitFor(() => {
      expect(region()).toBe(NONE)
    })
  })

  it('says that the read failed, not that no candidate is set', async () => {
    await open(() => ({ error: { detail: 'Engine did not answer' }, response: { status: 502 } }))
    press()
    await waitFor(() => {
      expect(region()).toContain('Candidates unavailable:')
    })
    expect(region()).toContain('Engine did not answer')
    expect(region()).not.toContain(NONE)
    expect(
      screen.getByRole('button', { name: 'Retry reading candidates of Check stock (t2)' }),
    ).toBeTruthy()
  })
})
