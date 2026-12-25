// @vitest-environment jsdom
// Issue #917 (P-31r2): the result list is a kit DataTable, so a responder can order a person's
// tasks by due date (setup mirrors PersonTaskSearchPage.test.tsx).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PersonTaskSearchPage } from './PersonTaskSearchPage'

const get = vi.fn()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: { GET: (...args: unknown[]) => get(...args) as unknown },
  }
})
vi.mock('../api/useEngines', () => ({
  useEngines: () => ({ data: [{ id: 'engine-a', name: 'Engine A', environment: 'dev' }] }),
}))
vi.mock('../api/me', () => ({
  useMe: () => ({ data: { username: 'me', roles: { 'engine-a': 'OPERATOR' } } }),
  roleOn: () => 'OPERATOR',
}))

afterEach(() => {
  cleanup()
  get.mockReset()
})

function renderPage(initialPath: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialPath]}>
        <PersonTaskSearchPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function task(id: string, name: string, over: Record<string, unknown>) {
  return {
    engineId: 'engine-a',
    processInstanceId: `pi-${id}`,
    taskId: id,
    taskName: name,
    processDefinitionKey: 'invoiceApproval',
    assignee: 'bob',
    createTime: '2026-07-10T10:00:00.000+0000',
    matchReason: 'ASSIGNED',
    ...over,
  }
}

// The order the BFF sends: late due, no due (claimable, so nothing to return), early due.
const ROWS = [
  task('t1', 'Late', { dueDate: '2026-07-20T10:00:00.000+0000' }),
  task('t2', 'Undated', { assignee: undefined, matchReason: 'CANDIDATE' }),
  task('t3', 'Early', { dueDate: '2026-07-12T10:00:00.000+0000' }),
]

async function renderRows() {
  get.mockResolvedValue({
    data: { rows: ROWS, perEngine: { 'engine-a': { ok: true, fetched: 3, total: 3 } } },
    error: undefined,
    response: { status: 200 },
  })
  renderPage('/tasks?person=bob')
  return screen.findByRole('table', { name: '3 tasks for bob' })
}

/** The task name of each body row, top to bottom. */
function order(table: HTMLElement): string[] {
  return within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) => /^(Late|Undated|Early)/.exec(row.textContent)?.[1] ?? row.textContent)
}

describe('PersonTaskSearchPage on the kit (#917)', () => {
  it('keeps the order the BFF sent and offers a sort on Due, none on Actions', async () => {
    const table = await renderRows()

    expect(order(table)).toEqual(['Late', 'Undated', 'Early'])
    expect(within(table).getByRole('columnheader', { name: 'Due' }).getAttribute('aria-sort')).toBe(
      'none',
    )
    const actions = within(table).getByRole('columnheader', { name: 'Actions' })
    expect(actions.hasAttribute('aria-sort')).toBe(false)
    expect(within(actions).queryByRole('button')).toBeNull()
  })

  it('orders by due date, a task without a due date last in both directions', async () => {
    const table = await renderRows()
    const due = within(table).getByRole('columnheader', { name: 'Due' })

    fireEvent.click(within(due).getByRole('button'))
    expect(due.getAttribute('aria-sort')).toBe('ascending')
    expect(order(table)).toEqual(['Early', 'Late', 'Undated'])

    fireEvent.click(within(due).getByRole('button'))
    expect(due.getAttribute('aria-sort')).toBe('descending')
    expect(order(table)).toEqual(['Late', 'Early', 'Undated'])
  })

  it('keeps each row with its own actions after a sort', async () => {
    const table = await renderRows()

    fireEvent.click(
      within(within(table).getByRole('columnheader', { name: 'Due' })).getByRole('button'),
    )

    const rows = within(table).getAllByRole('row').slice(1)
    const disabled = rows.map((row) =>
      within(row).getByRole('button', { name: 'Return to team' }).hasAttribute('disabled'),
    )
    expect(disabled).toEqual([false, false, true]) // only the unassigned task has nothing to return
    expect(within(rows[2]).getByRole('note').textContent).toContain('Blocked: already unassigned')
    expect(within(rows[2]).getByText('Claimable')).toBeTruthy()
  })
})
