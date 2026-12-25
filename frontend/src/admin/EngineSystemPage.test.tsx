// @vitest-environment jsdom
// Issue #627: the table section must render one row per table from what real 6.8 and 7.1
// engines answer. The payload is built from the recorded /management/tables fixtures the
// backend wire tests use, mapped the way EngineSystemInfoService maps them (name + count).
import { readFileSync } from 'node:fs'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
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

/** The page reads two paths: the engine list (health panel, #879) and this engine's system info. */
function answer(system: unknown, engines: unknown[] = []) {
  get.mockImplementation((path: string) =>
    Promise.resolve({
      data: path === '/api/engines' ? engines : system,
      error: undefined,
      response: { status: 200 },
    }),
  )
}

function recordedTables(major: string): { name: string; count: number }[] {
  const raw = readFileSync(
    `../backend/src/test/resources/wire/${major}/management-tables.json`,
    'utf8',
  )
  return (JSON.parse(raw) as { name: string; count: number }[]).map(({ name, count }) => ({
    name,
    count,
  }))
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

describe('EngineSystemPage (#627)', () => {
  it.each(['6.8', '7.1'])('renders one row per table from a recorded %s answer', async (major) => {
    const tables = recordedTables(major)
    answer({
      engineId: 'engine-a',
      version: major,
      properties: {},
      tables,
      failures: [],
      metricsStatus: 'disabled',
    })

    renderPage()

    const table = await screen.findByRole('table')
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows).toHaveLength(tables.length)
    const procdef = tables.find((t) => t.name === 'ACT_RE_PROCDEF')
    expect(procdef).toBeDefined()
    const row = within(table).getByText('ACT_RE_PROCDEF').closest('tr')
    expect(row?.textContent).toBe(`ACT_RE_PROCDEF${String(procdef?.count)}`)
    expect(screen.queryByText(/Unavailable/)).toBeNull()
  })
})

describe('EngineSystemPage health view (#879)', () => {
  const VERSION_ONLY = {
    engineId: 'engine-a',
    version: '7.1.0',
    properties: {},
    tables: [],
    failures: [],
    metricsStatus: 'disabled',
  }

  it('shows the health of the engine from the engine list, also without the admin-only read', async () => {
    answer(VERSION_ONLY, [
      {
        id: 'engine-a',
        reachable: true,
        adviceLevel: 'CRIT',
        advice: 'Dead-letter jobs are piling up.',
        jobLanes: { executable: 1, timer: 2, suspended: 3, deadletter: 4 },
      },
    ])

    renderPage()

    const health = await screen.findByRole('region', { name: 'Health' })
    const verdict = await within(health).findByText('Verdict')
    expect(verdict.nextElementSibling?.textContent).toBe('CRIT — Dead-letter jobs are piling up.')
    expect(within(health).getByText('Dead-letter jobs').nextElementSibling?.textContent).toBe('4')
    expect(get).toHaveBeenCalledWith('/api/engines')
  })

  it('says why there are no table counts instead of drawing an empty table', async () => {
    answer(VERSION_ONLY)

    renderPage()

    expect(await screen.findByText('Version: 7.1.0')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
    expect(
      screen.getByText('No table counts to show. They need ADMIN on this engine.'),
    ).toBeTruthy()
  })
})
