// @vitest-environment jsdom
// P-36b (#924): the Kind filter of the Definitions page. `?kind=BPMN|CMMN` lives in the URL
// and filters the rows in the browser (GET /api/definitions has no kind parameter); the
// Cases page links to the CMMN view.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CasesPage } from '../case/CasesPage'
import { DefinitionsPage } from './DefinitionsPage'

type Init = { params?: { query?: Record<string, unknown> } } | undefined
const get = vi.fn<(path: string, init?: Init) => Promise<unknown>>()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: { GET: (path: string, init?: Init) => get(path, init) },
  }
})

function definition(kind: 'BPMN' | 'CMMN', key: string) {
  return {
    engineId: 'engine-a',
    kind,
    definitionId: `${key}:1:x`,
    key,
    name: key,
    version: 1,
    latest: true,
    suspended: false,
    runningCount: 1,
    countLowerBound: false,
    protectedDefinition: false,
  }
}

let definitions: unknown[] = []

beforeEach(() => {
  vi.useFakeTimers()
  definitions = [definition('BPMN', 'order'), definition('CMMN', 'claim')]
  get.mockImplementation((path: string) => {
    let data: unknown = {}
    if (path === '/api/definitions')
      data = { countsBounded: false, perEngine: { 'engine-a': { ok: true } }, definitions }
    if (path === '/api/engines') data = [{ id: 'engine-a', capabilities: { scopeType: true } }]
    return Promise.resolve({ data, error: undefined, response: { status: 200 } })
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  get.mockReset()
})

let search = ''
function LocationProbe() {
  search = useLocation().search
  return null
}

async function open(url: string, page: ReactNode = <DefinitionsPage />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        {page}
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
}

/** The Key cell of every body row. */
function keys(): (string | null)[] {
  const body = screen.getByRole('table').querySelector('tbody') as HTMLElement
  return within(body)
    .getAllByRole('row')
    .map((row) => row.querySelector('code')?.textContent ?? null)
}

function kindSelect(): HTMLSelectElement {
  return screen.getByRole<HTMLSelectElement>('combobox', { name: 'Kind' })
}

describe('DefinitionsPage kind filter', () => {
  it('shows both kinds and All selected without a kind in the URL', async () => {
    await open('/definitions?sort=key:asc')
    expect(keys()).toEqual(['claim', 'order'])
    expect(kindSelect().value).toBe('')
    expect([...kindSelect().options].map((option) => option.text)).toEqual(['All', 'BPMN', 'CMMN'])
  })

  it('shows only CMMN rows for ?kind=CMMN', async () => {
    await open('/definitions?kind=CMMN')
    expect(keys()).toEqual(['claim'])
    expect(kindSelect().value).toBe('CMMN')
  })

  it('shows only BPMN rows for ?kind=BPMN', async () => {
    await open('/definitions?kind=BPMN')
    expect(keys()).toEqual(['order'])
  })

  it('treats an unknown kind in the URL as All', async () => {
    await open('/definitions?kind=DMN&sort=key:asc')
    expect(keys()).toEqual(['claim', 'order'])
    expect(kindSelect().value).toBe('')
  })

  it('writes the selected kind into the URL, filters without a new request, and All removes it', async () => {
    await open('/definitions')
    fireEvent.change(kindSelect(), { target: { value: 'CMMN' } })
    expect(search).toBe('?kind=CMMN')
    expect(keys()).toEqual(['claim'])
    fireEvent.change(kindSelect(), { target: { value: '' } })
    expect(search).toBe('')
    expect(keys()).toHaveLength(2)
    expect(get.mock.calls.filter(([path]) => path === '/api/definitions')).toHaveLength(1)
  })

  it('says that no case definitions exist when the CMMN filter leaves no row', async () => {
    definitions = [definition('BPMN', 'order')]
    await open('/definitions?kind=CMMN')
    expect(screen.queryByText('No case definitions on the engines you can read.')).not.toBeNull()
    expect(screen.queryByText('No definitions match.')).toBeNull()
  })

  it('keeps the general empty text for the BPMN filter', async () => {
    definitions = [definition('CMMN', 'claim')]
    await open('/definitions?kind=BPMN')
    expect(screen.queryByText('No definitions match.')).not.toBeNull()
  })
})

describe('CasesPage', () => {
  it('links to the Definitions page filtered to CMMN', async () => {
    await open('/cases', <CasesPage />)
    const link = screen.queryByRole('link', { name: 'Case definitions on the Definitions page' })
    expect(link?.getAttribute('href')).toBe('/definitions?kind=CMMN')
  })
})
