// @vitest-environment jsdom
// #991: the list of case instances. A row opens the case page, the filters live in the URL, and an
// engine that was not read, ignored a filter or has no CMMN is named instead of counting as empty.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CaseInstancesPage } from './CaseInstancesPage'

type Init = { params?: { query?: Record<string, unknown> } } | undefined
const get = vi.fn<(path: string, init?: Init) => Promise<unknown>>()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: {
      GET: (path: string, init?: Init) =>
        path === '/api/engines'
          ? Promise.resolve({
              data: [{ id: 'engine-a' }, { id: 'engine-7' }],
              error: undefined,
              response: { status: 200 },
            })
          : get(path, init),
    },
  }
})

const CASE = {
  engineId: 'engine-a',
  caseInstanceId: 'case-1',
  businessKey: 'ORDER 1',
  state: 'ACTIVE',
  startTime: '2026-12-09T10:00:00Z',
  caseDefinitionId: 'def-2',
  caseDefinitionKey: 'claim',
  caseDefinitionVersion: 2,
}
const READ_A = { engineId: 'engine-a', outcome: 'READ', read: 1, total: 1 }
const NONE_A = { engineId: 'engine-a', outcome: 'READ', read: 0, total: 0 }
const NONE_7 = { engineId: 'engine-7', outcome: 'READ', read: 0, total: 0 }

function ok(rows: unknown[], engines: unknown[], nextCursor?: string) {
  return { data: { rows, engines, nextCursor }, error: undefined, response: { status: 200 } }
}

let search = ''
function LocationProbe() {
  search = useLocation().search
  return null
}

function open(url = '/cases/instances') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <CaseInstancesPage />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** The query of the last request for cases. */
function asked(): unknown {
  return get.mock.lastCall?.[1]?.params?.query
}

function bodyRows(): HTMLElement[] {
  const table = screen.getByRole('table', { name: 'Case instances' })
  return within(within(table).getAllByRole('rowgroup')[1]).getAllByRole('row')
}

beforeEach(() => {
  get.mockResolvedValue(ok([CASE], [READ_A, NONE_7]))
})

afterEach(() => {
  cleanup()
  get.mockReset()
})

describe('CaseInstancesPage', () => {
  it('lists id, business key, state, start, definition and engine, and the id opens the case', async () => {
    open()

    const link = await screen.findByRole('link', { name: 'case-1' })
    expect(link.getAttribute('href')).toBe('/case/engine-a/case-1')
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual([
      'Case',
      'Business key',
      'State',
      'Started',
      'Definition',
      'Engine',
    ])
    const cells = within(bodyRows()[0])
      .getAllByRole('cell')
      .map((cell) => cell.textContent)
    expect(cells.filter((_, index) => index !== 3)).toEqual([
      'case-1',
      'ORDER 1',
      'ACTIVE',
      'claim v2',
      'engine-a',
    ])
    expect(get.mock.lastCall?.[0]).toBe('/api/cases')
    expect(asked()).toEqual({ state: 'running' })
    expect(screen.getByText('Showing 1 of 1 cases.')).toBeTruthy()
  })

  it('sends the filters of the URL and shows them in the form', async () => {
    open('/cases/instances?state=ended&engine=engine-a&key=claim&definition=def-2&businessKey=A+1')

    await screen.findByRole('link', { name: 'case-1' })
    expect(asked()).toEqual({
      state: 'ended',
      engineId: 'engine-a',
      caseDefinitionKey: 'claim',
      caseDefinitionId: 'def-2',
      businessKey: 'A 1',
    })
    expect(screen.getByLabelText<HTMLSelectElement>('State').value).toBe('ended')
    expect(screen.getByLabelText<HTMLSelectElement>('Engine').value).toBe('engine-a')
    expect(screen.getByLabelText<HTMLInputElement>('Case definition key').value).toBe('claim')
    expect(screen.getByLabelText<HTMLInputElement>('Business key').value).toBe('A 1')
    expect(screen.getByRole('columnheader', { name: 'Ended' })).toBeTruthy()
  })

  it('puts typed filters into the URL on Apply, trimmed', async () => {
    open()
    await screen.findByRole('link', { name: 'case-1' })

    fireEvent.change(screen.getByLabelText('Case definition key'), { target: { value: ' claim ' } })
    fireEvent.change(screen.getByLabelText('Business key'), { target: { value: 'ORDER 1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))

    expect(search).toBe('?key=claim&businessKey=ORDER+1')
    await waitFor(() => {
      expect(asked()).toEqual({
        state: 'running',
        caseDefinitionKey: 'claim',
        businessKey: 'ORDER 1',
      })
    })
  })

  it('keeps typed text when a select changes', async () => {
    open()
    await screen.findByRole('link', { name: 'case-1' })

    fireEvent.change(screen.getByLabelText('Business key'), { target: { value: 'ORDER 1' } })
    fireEvent.change(screen.getByLabelText('State'), { target: { value: 'ended' } })

    expect(search).toBe('?state=ended&businessKey=ORDER+1')
    expect(screen.getByLabelText<HTMLInputElement>('Business key').value).toBe('ORDER 1')
  })

  it('says that a link narrowed the list to one version and leads to all versions', async () => {
    open('/cases/instances?engine=engine-a&key=claim&definition=def-2')
    await screen.findByRole('link', { name: 'case-1' })

    expect(screen.getByText(/^Only cases of the case definition version/).textContent).toBe(
      'Only cases of the case definition version def-2. Show all versions',
    )
    fireEvent.click(screen.getByRole('link', { name: 'Show all versions' }))

    expect(search).toBe('?engine=engine-a&key=claim')
  })

  it('drops the version when another definition key or engine is chosen', async () => {
    open('/cases/instances?key=claim&definition=def-2')
    await screen.findByRole('link', { name: 'case-1' })
    fireEvent.change(screen.getByLabelText('Case definition key'), { target: { value: 'audit' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
    expect(search).toBe('?key=audit')
    cleanup()

    open('/cases/instances?engine=engine-a&definition=def-2')
    await screen.findByRole('link', { name: 'case-1' })
    fireEvent.change(screen.getByLabelText('Engine'), { target: { value: 'engine-7' } })
    expect(search).toBe('?engine=engine-7')
  })

  it('an empty result says what was searched and where', async () => {
    get.mockResolvedValue(ok([], [NONE_A, NONE_7]))
    open('/cases/instances?key=claim&businessKey=A+1')

    expect(
      await screen.findByText(
        'No running cases with case definition key claim and business key A 1 on engine-a, engine-7.',
      ),
    ).toBeTruthy()
  })

  it('an empty result without a filter names the state and the engines only', async () => {
    get.mockResolvedValue(ok([], [NONE_A]))
    open('/cases/instances?state=ended')

    expect(await screen.findByText('No ended cases on engine-a.')).toBeTruthy()
  })

  it('names an engine that was not read, ignored a filter or has no CMMN, never as empty', async () => {
    get.mockResolvedValue(
      ok(
        [],
        [
          { engineId: 'e-down', outcome: 'FAILED', read: 0, total: 0, error: 'timed out' },
          { engineId: 'e-ignores', outcome: 'FILTER_IGNORED', read: 0, total: 0 },
          { engineId: 'e-old', outcome: 'NO_CMMN', read: 0, total: 0 },
        ],
      ),
    )
    open('/cases/instances?key=claim')

    expect(await screen.findByText('e-down: not read. timed out')).toBeTruthy()
    expect(
      screen.getByText(
        'e-ignores: left out. This engine did not apply a filter you set, so its cases are not shown.',
      ),
    ).toBeTruthy()
    expect(screen.getByText('e-old: CMMN cases are not available on this engine.')).toBeTruthy()
    expect(screen.getByRole('cell', { name: 'No engine was read.' })).toBeTruthy()
    expect(screen.queryByText(/^Showing/)).toBeNull()
  })

  it('loads the next page behind the cursor and keeps the count when an engine drops out', async () => {
    get.mockResolvedValueOnce(
      ok(
        [CASE],
        [
          { ...READ_A, total: 2 },
          { ...NONE_7, total: 1 },
        ],
        'cursor-1',
      ),
    )
    get.mockResolvedValue(
      ok(
        [{ ...CASE, engineId: 'engine-7', caseInstanceId: 'case-7' }],
        [
          { engineId: 'engine-a', outcome: 'FAILED', read: 0, total: 0, error: 'timed out' },
          { ...NONE_7, read: 1, total: 1 },
        ],
      ),
    )
    open('/cases/instances?key=claim')

    fireEvent.click(await screen.findByRole('button', { name: 'Load more cases' }))

    await screen.findByRole('link', { name: 'case-7' })
    expect(asked()).toEqual({
      state: 'running',
      caseDefinitionKey: 'claim',
      cursor: 'cursor-1',
    })
    expect(bodyRows()).toHaveLength(2)
    expect(screen.getByText('Showing 2 of 3 cases.')).toBeTruthy()
    expect(screen.getByText('engine-a: not read. timed out')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Load more cases' })).toBeNull()
  })

  it('leads back to the Cases page', () => {
    open()

    const trail = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(within(trail).getByRole('link', { name: 'Cases' }).getAttribute('href')).toBe('/cases')
  })
})
