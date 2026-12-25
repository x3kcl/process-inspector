// @vitest-environment jsdom
// Issue #914 (P-31g): the table counts are a kit DataTable (named, sortable), the read goes
// through QueryState (Retry), and the reason for missing counts follows what the BFF said.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EngineSystemPage } from './EngineSystemPage'

const get = vi.fn()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: { GET: (...args: unknown[]) => get(...args) as unknown },
  }
})

afterEach(() => {
  cleanup()
  get.mockReset()
})

const ADMIN_SENTENCE = 'No table counts to show. They need ADMIN on this engine.'

function system(over: Record<string, unknown>) {
  return {
    engineId: 'engine-a',
    version: '7.1.0',
    properties: {},
    tables: [],
    failures: [],
    metricsStatus: 'absent',
    ...over,
  }
}

function answer(body: unknown) {
  get.mockImplementation((path: string) =>
    Promise.resolve({
      data: path === '/api/engines' ? [] : body,
      error: undefined,
      response: { status: 200 },
    }),
  )
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/admin/engines/engine-a/system']}>
        <Routes>
          <Route path="/admin/engines/:id/system" element={<EngineSystemPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function bodyRows(table: HTMLElement): (string | null)[] {
  return within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) => row.textContent)
}

describe('EngineSystemPage on the kit (#914)', () => {
  it('names the table and sorts it by row count', async () => {
    answer(
      system({
        tables: [
          { name: 'ACT_RU_JOB', count: 40 },
          { name: 'ACT_GE_PROPERTY', count: 9 },
          { name: 'ACT_HI_PROCINST', count: 1200 },
          { name: 'ACT_RU_BROKEN' },
        ],
      }),
    )

    renderPage()

    const table = await screen.findByRole('table', { name: 'Table counts' })
    const rows = within(table).getByRole('columnheader', { name: 'Rows' })
    expect(rows.getAttribute('aria-sort')).toBe('none')
    expect(
      within(table).getByRole('columnheader', { name: 'Table' }).getAttribute('aria-sort'),
    ).toBe('none')

    fireEvent.click(within(rows).getByRole('button'))

    expect(rows.getAttribute('aria-sort')).toBe('ascending')
    // By value, not by text ('1200' < '40' < '9' as strings); a table without a count stays last.
    expect(bodyRows(table)).toEqual([
      'ACT_GE_PROPERTY9',
      'ACT_RU_JOB40',
      'ACT_HI_PROCINST1200',
      'ACT_RU_BROKEN—',
    ])
  })

  it('says the read failed when the engine refused the table read', async () => {
    answer(system({ failures: ['tables'] }))

    renderPage()

    expect(await screen.findByText('Table counts could not be read from this engine.')).toBeTruthy()
    expect(screen.queryByText(ADMIN_SENTENCE)).toBeNull()
    expect(screen.getByText('Unavailable: tables')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('says the counts are switched off, and does not list that as unavailable', async () => {
    answer(system({ failures: ['tables-disabled'] }))

    renderPage()

    expect(
      await screen.findByText(
        'Table counts are switched off on this engine (flowable.rest.table-management.enabled).',
      ),
    ).toBeTruthy()
    expect(screen.queryByText(ADMIN_SENTENCE)).toBeNull()
    expect(screen.queryByText(/Unavailable:/)).toBeNull()
  })

  it('keeps the other failed sections in the unavailable line', async () => {
    answer(system({ failures: ['properties', 'tables-disabled'] }))

    renderPage()

    expect(await screen.findByText('Unavailable: properties')).toBeTruthy()
  })

  it('keeps the ADMIN sentence for the version-only answer', async () => {
    answer(system({ metricsStatus: 'version-only' }))

    renderPage()

    expect(await screen.findByText(ADMIN_SENTENCE)).toBeTruthy()
  })

  it('offers Retry when the read failed', async () => {
    get.mockImplementation((path: string) =>
      Promise.resolve(
        path === '/api/engines'
          ? { data: [], error: undefined, response: { status: 200 } }
          : {
              data: undefined,
              error: { status: 502, code: 'bad_gateway', title: 'Bad Gateway', detail: 'down' },
              response: { status: 502 },
            },
      ),
    )

    renderPage()

    const alert = await screen.findByRole('alert')
    const before = get.mock.calls.filter(([path]) => path !== '/api/engines').length
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    expect(get.mock.calls.filter(([path]) => path !== '/api/engines').length).toBe(before + 1)
  })
})
