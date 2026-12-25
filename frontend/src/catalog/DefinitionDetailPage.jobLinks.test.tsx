// @vitest-environment jsdom
// P-35b (#923): a lane count on the definition's jobs tab links to the Jobs page for that
// lane, engine and definition (the URL keys the Jobs page reads: lane, engine, definition).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DefinitionDetailPage } from './DefinitionDetailPage'

const get = vi.fn<(path: string) => Promise<unknown>>()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: { GET: (path: string) => get(path) },
  }
})
vi.mock('../inspect/DiagramCanvas', () => ({ DiagramCanvas: () => <div>diagram stub</div> }))
vi.mock('./heat/HeatTab', () => ({ HeatTab: () => <div>heat stub</div> }))

const BASE = '/api/definitions/{engineId}/{definitionId}'
const DEF = 'alpha:2:abc'

beforeEach(() => {
  const responses: Record<string, unknown> = {
    '/api/me': { username: 'viewer', roles: {} },
    [BASE]: {
      engineId: 'eng1',
      definitionId: DEF,
      key: 'alpha',
      version: 2,
      kind: 'BPMN',
      versions: [{ definitionId: DEF, version: 2, latest: true }],
    },
    [`${BASE}/jobs`]: {
      scope: 'BPMN',
      lanes: [
        { lane: 'executable', total: 0, lowerBound: false },
        { lane: 'timer', total: 0, lowerBound: true },
        { lane: 'suspended', total: 3, lowerBound: true },
        { lane: 'deadletter', total: 2, lowerBound: false },
      ],
    },
  }
  get.mockImplementation((path: string) =>
    Promise.resolve({ data: responses[path] ?? {}, error: undefined, response: { status: 200 } }),
  )
})

afterEach(() => {
  cleanup()
  get.mockReset()
})

/** The table row of one lane, once the jobs tab has loaded. */
async function laneRow(lane: string): Promise<HTMLElement> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/definitions/eng1/${encodeURIComponent(DEF)}?tab=jobs`]}>
        <Routes>
          <Route path="/definitions/:engineId/:definitionId" element={<DefinitionDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const cell = await screen.findByRole('cell', { name: lane })
  return cell.closest('tr') as HTMLElement
}

function link(row: HTMLElement): { text: string | null; href: string | null } | null {
  const anchor = within(row).queryByRole('link')
  return anchor === null ? null : { text: anchor.textContent, href: anchor.getAttribute('href') }
}

describe('DefinitionDetailPage job lane links', () => {
  it('links a lane with jobs to the Jobs page for that lane, engine and definition', async () => {
    expect(link(await laneRow('deadletter'))).toEqual({
      text: '2',
      href: '/jobs?lane=deadletter&engine=eng1&definition=alpha%3A2%3Aabc',
    })
  })

  it('keeps a lane without jobs as plain text', async () => {
    const row = await laneRow('executable')
    expect(link(row)).toBeNull()
    expect(within(row).queryByRole('cell', { name: '0' })).not.toBeNull()
  })

  it('links a lower-bound count and keeps its marker', async () => {
    expect(link(await laneRow('suspended'))).toEqual({
      text: '≥ 3',
      href: '/jobs?lane=suspended&engine=eng1&definition=alpha%3A2%3Aabc',
    })
  })

  it('links a lower-bound zero: the count failed, the lane may hold jobs', async () => {
    expect(link(await laneRow('timer'))).toEqual({
      text: '≥ 0',
      href: '/jobs?lane=timer&engine=eng1&definition=alpha%3A2%3Aabc',
    })
  })
})
