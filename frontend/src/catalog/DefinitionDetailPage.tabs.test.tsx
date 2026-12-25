// @vitest-environment jsdom
// P-35a (#911): the definition detail keeps its tab in the URL (?tab=, as the instance page
// does), and an empty tab says so in one sentence instead of a bare header row or an empty
// dropdown.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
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
const V2 = { definitionId: DEF, version: 2, latest: true }
const V1 = { definitionId: 'alpha:1:old', version: 1, latest: false }
const LANES = ['async', 'timer', 'suspended', 'deadletter']

let responses: Record<string, unknown>

function detail(versions: unknown[]) {
  return {
    engineId: 'engine-a',
    definitionId: DEF,
    key: 'alpha',
    version: 2,
    kind: 'BPMN',
    versions,
  }
}

beforeEach(() => {
  responses = {
    '/api/me': { username: 'viewer', roles: {} },
    [BASE]: detail([V2, V1]),
    [`${BASE}/xml`]: { xml: '<definitions/>' },
    [`${BASE}/subscriptions`]: {
      scope: 'BPMN',
      complete: true,
      subscriptions: [{ id: 's1', eventType: 'message', eventName: 'orderPlaced' }],
    },
    [`${BASE}/jobs`]: {
      scope: 'BPMN',
      lanes: LANES.map((lane) => ({ lane, total: 2, lowerBound: false })),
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

let search = ''
function LocationProbe() {
  search = useLocation().search
  return null
}

function open(query: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/definitions/engine-a/${encodeURIComponent(DEF)}${query}`]}>
        <Routes>
          <Route path="/definitions/:engineId/:definitionId" element={<DefinitionDetailPage />} />
        </Routes>
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function selectedTabs(): string[] {
  return screen
    .getAllByRole('tab')
    .filter((tab) => tab.getAttribute('aria-selected') === 'true')
    .map((tab) => tab.textContent)
}

function requested(): string[] {
  return get.mock.calls.map(([path]) => path)
}

describe('DefinitionDetailPage tab in the URL', () => {
  it('opens the tab named in ?tab= and loads its data', async () => {
    open('?tab=jobs')
    expect(selectedTabs()).toEqual(['jobs'])
    expect(await screen.findByRole('cell', { name: 'deadletter' })).toBeTruthy()
    expect(requested()).toContain(`${BASE}/jobs`)
  })

  it('writes the clicked tab to the URL and keeps other params', () => {
    open('?from=search')
    fireEvent.click(screen.getByRole('tab', { name: 'compare' }))
    expect(search).toBe('?from=search&tab=compare')
    expect(selectedTabs()).toEqual(['compare'])
  })

  it('leaves the param out for the default tab', () => {
    open('?tab=xml')
    fireEvent.click(screen.getByRole('tab', { name: 'diagram' }))
    expect(search).toBe('')
    expect(selectedTabs()).toEqual(['diagram'])
  })

  it('falls back to diagram on an unknown tab value', () => {
    open('?tab=garbage')
    expect(selectedTabs()).toEqual(['diagram'])
  })
})

describe('DefinitionDetailPage empty tabs', () => {
  it('says that there are no event subscriptions instead of an empty table', async () => {
    responses[`${BASE}/subscriptions`] = { scope: 'BPMN', complete: true, subscriptions: [] }
    open('?tab=subscriptions')
    expect(await screen.findByText('No event subscriptions.')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('keeps the subscriptions table when there are rows', async () => {
    open('?tab=subscriptions')
    expect(await screen.findByRole('cell', { name: 'orderPlaced' })).toBeTruthy()
    expect(screen.queryByText('No event subscriptions.')).toBeNull()
  })

  it('keeps the table when an empty subscription list is only a lower bound', async () => {
    responses[`${BASE}/subscriptions`] = { scope: 'BPMN', complete: false, subscriptions: [] }
    open('?tab=subscriptions')
    expect(await screen.findByText('Subscription list is a lower bound.')).toBeTruthy()
    expect(screen.queryByText('No event subscriptions.')).toBeNull()
  })

  it('says that there is nothing to compare when only one version is deployed', async () => {
    responses[BASE] = detail([V2])
    open('?tab=compare')
    expect(await screen.findByText('Only one version deployed — nothing to compare.')).toBeTruthy()
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('offers the other version when two are deployed', async () => {
    open('?tab=compare')
    expect(await screen.findByRole('option', { name: 'v1' })).toBeTruthy()
    expect(screen.queryByText('Only one version deployed — nothing to compare.')).toBeNull()
  })

  it('says that there are no jobs when every lane is empty', async () => {
    responses[`${BASE}/jobs`] = {
      scope: 'BPMN',
      lanes: LANES.map((lane) => ({ lane, total: 0, lowerBound: false })),
    }
    open('?tab=jobs')
    expect(await screen.findByText('No jobs for this definition.')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('keeps the lanes when a zero is only a lower bound', async () => {
    responses[`${BASE}/jobs`] = {
      scope: 'BPMN',
      lanes: LANES.map((lane) => ({ lane, total: 0, lowerBound: lane === 'timer' })),
    }
    open('?tab=jobs')
    expect(await screen.findByRole('cell', { name: '≥ 0' })).toBeTruthy()
    expect(screen.queryByText('No jobs for this definition.')).toBeNull()
  })
})
