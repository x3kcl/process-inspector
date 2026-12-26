// @vitest-environment jsdom
// P-36 (#905): /cases is the door to CMMN. It lists the case definitions of the engines that
// offer CMMN, says which engines do not, and leads to the cases themselves (#991): the running
// count opens the list of the cases it counts, and one known case opens through the ID box.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CasesPage } from './CasesPage'

type Init = { params?: { query?: Record<string, unknown> } } | undefined
const get = vi.fn<(path: string, init?: Init) => Promise<unknown>>()
let engines: unknown[] = []
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: {
      GET: (path: string, init?: Init) =>
        path === '/api/engines'
          ? Promise.resolve({ data: engines, error: undefined, response: { status: 200 } })
          : get(path, init),
    },
  }
})

const WITH_CMMN = { id: 'engine-a', capabilities: { scopeType: true } }
const WITHOUT_CMMN = { id: 'engine-b', capabilities: { scopeType: false } }

beforeEach(() => {
  vi.useFakeTimers()
  engines = [WITH_CMMN, WITHOUT_CMMN]
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  get.mockReset()
})

const BPMN = {
  engineId: 'engine-a',
  definitionId: 'order:3:901',
  key: 'order',
  kind: 'BPMN',
  version: 3,
  runningCount: 9,
}
const CMMN = {
  engineId: 'engine-a',
  definitionId: 'c0ffee-1',
  key: 'claim file',
  kind: 'CMMN',
  name: 'Claim file',
  version: 2,
  runningCount: 4,
}

function ok(definitions: unknown[], extra: Record<string, unknown> = {}) {
  return {
    data: { definitions, perEngine: {}, ...extra },
    error: undefined,
    response: { status: 200 },
  }
}

let search = ''
function LocationProbe() {
  search = useLocation().search
  return null
}

/** Lets promises settle and moves the fake clock by `ms`. */
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

async function open(url = '/cases') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <CasesPage />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  // Two rounds: the engine list first, then the definitions it allows the page to ask for.
  await advance(0)
  await advance(1)
}

function bodyRows(): HTMLElement[] {
  const table = screen.getByRole('table', { name: 'Case definitions' })
  return within(within(table).getAllByRole('rowgroup')[1]).getAllByRole('row')
}

function cells(row: HTMLElement): (string | null)[] {
  return within(row)
    .getAllByRole('cell')
    .map((cell) => cell.textContent)
}

describe('CasesPage', () => {
  it('lists only the case definitions, with links to its cases, the definition and its versions', async () => {
    get.mockResolvedValue(ok([BPMN, CMMN]))
    await open()

    expect(screen.getByRole('heading', { level: 1, name: 'Cases' })).toBeTruthy()
    expect(get).toHaveBeenCalledTimes(1)
    expect(get.mock.calls[0][0]).toBe('/api/definitions')
    expect(get.mock.calls[0][1]?.params?.query).toEqual({ latestOnly: true })
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual([
      'Key',
      'Version',
      'Engine',
      'Name',
      'Running',
      'Links',
    ])
    const rows = bodyRows()
    expect(rows).toHaveLength(1)
    expect(cells(rows[0]).slice(0, 5)).toEqual(['claim file', 'v2', 'engine-a', 'Claim file', '4'])
    expect(
      within(rows[0])
        .getAllByRole('link')
        .map((link) => [link.textContent, link.getAttribute('href')]),
    ).toEqual([
      ['4', '/cases/instances?engine=engine-a&key=claim+file&definition=c0ffee-1'],
      ['Open', '/definitions/engine-a/c0ffee-1'],
      ['Versions', '/case-definitions/engine-a/claim%20file/versions'],
    ])
  })

  it('names what the running-count link opens', async () => {
    get.mockResolvedValue(ok([CMMN]))
    await open()

    expect(screen.getByRole('link', { name: 'Running cases of claim file: 4' }).textContent).toBe(
      '4',
    )
  })

  it('names each engine that does not offer CMMN', async () => {
    get.mockResolvedValue(ok([CMMN]))
    await open()

    expect(screen.getByText('engine-b: CMMN cases are not available on this engine.')).toBeTruthy()
    expect(screen.queryByText(/^engine-a: CMMN cases are not available/)).toBeNull()
  })

  it('says so when no engine offers CMMN, shows no table and asks for no definitions', async () => {
    engines = [WITHOUT_CMMN, { id: 'engine-c' }]
    await open()

    expect(screen.getByText('None of the engines you can read offers CMMN cases.')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByText(/CMMN cases are not available on this engine/)).toBeNull()
    expect(get).not.toHaveBeenCalled()
  })

  it('says what the page lists, how to reach a case, and links the list of all cases', async () => {
    get.mockResolvedValue(ok([CMMN]))
    await open()

    expect(
      screen.getByText(
        'This page lists case definitions. A running count opens the list of those cases. If you know the id of a case, paste its id into the ID box in the header.',
      ),
    ).toBeTruthy()
    expect(screen.getByRole('link', { name: 'All case instances' }).getAttribute('href')).toBe(
      '/cases/instances',
    )
  })

  it('shows the same hint when no engine offers CMMN', async () => {
    engines = []
    await open()

    expect(screen.getByText(/paste its id into the ID box in the header/)).toBeTruthy()
  })

  it('shows a loading status until the definitions arrive', async () => {
    get.mockReturnValue(new Promise(() => {}))
    await open()

    expect(screen.getByRole('status').textContent).toBe('Loading case definitions…')
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('shows a failed request as an alert with a Retry that asks again', async () => {
    get.mockResolvedValueOnce({ data: undefined, error: {}, response: { status: 500 } })
    get.mockResolvedValue(ok([CMMN]))
    await open()

    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Retry' }))
    await advance(0)
    expect(get).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(bodyRows()).toHaveLength(1)
  })

  it('says so when the engines hold no case definition', async () => {
    get.mockResolvedValue(ok([BPMN]))
    await open()

    expect(screen.getByRole('cell', { name: 'No case definitions are deployed.' })).toBeTruthy()
  })

  it('marks a bounded count, an unknown count and keeps the lower-bound and per-engine notes', async () => {
    get.mockResolvedValue(
      ok(
        [
          { ...CMMN, countLowerBound: true },
          {
            ...CMMN,
            definitionId: 'c0ffee-2',
            key: 'audit',
            name: undefined,
            runningCount: undefined,
          },
        ],
        {
          countsBounded: true,
          perEngine: { 'engine-a': { ok: true }, 'engine-d': { ok: false, error: 'timed out' } },
        },
      ),
    )
    await open()

    const rows = bodyRows()
    expect(cells(rows[0])[4]).toBe('≥ 4')
    expect(cells(rows[1]).slice(3, 5)).toEqual(['—', 'unknown'])
    expect(
      screen.getByText('Counts are a lower bound — a list or a count leg was capped or failed.'),
    ).toBeTruthy()
    expect(screen.getByText('engine-d: timed out')).toBeTruthy()
  })

  it('sorts by a header click and keeps the sort in the URL', async () => {
    get.mockResolvedValue(ok([CMMN, { ...CMMN, definitionId: 'c0ffee-2', key: 'audit' }]))
    await open()

    fireEvent.click(screen.getByRole('button', { name: 'Key' }))
    await advance(0)
    expect(bodyRows().map((row) => cells(row)[0])).toEqual(['audit', 'claim file'])
    expect(search).toBe('?sort=key%3Aasc')
    expect(get).toHaveBeenCalledTimes(1)
  })
})
