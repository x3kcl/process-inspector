// @vitest-environment jsdom
// P-34b (#913): the Definitions page reads the Stage-0 triage once and shows, per definition
// key, the failed instances and the oldest failure, most-failing first. Lower bounds and
// unknowns are labelled, never shown as exact or zero.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DefinitionsPage } from './DefinitionsPage'

const get = vi.fn<(path: string) => Promise<unknown>>()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: { GET: (path: string) => get(path) },
  }
})

const T0 = '2026-11-01T07:00:00.000Z'
const T1 = '2026-11-10T07:00:00.000Z'

function definition(engineId: string, key: string, kind = 'BPMN') {
  return {
    engineId,
    kind,
    definitionId: `${key}:2:${engineId}`,
    key,
    name: `${key} process`,
    version: 2,
    latest: true,
    suspended: false,
    runningCount: 1,
    countLowerBound: false,
    protectedDefinition: false,
  }
}

const LEG = { ok: true, dlqScan: 'complete', deadletterTruncated: false }

interface Triage {
  perEngine: Record<string, { ok: boolean; dlqScan?: string; deadletterTruncated: boolean }>
  definitionFailures: Record<string, unknown[]>
}

let triage: Triage | 'error'

beforeEach(() => {
  triage = {
    perEngine: { 'engine-a': LEG, 'engine-b': LEG },
    definitionFailures: {
      'engine-a': [
        { key: 'alpha', version: 2, failedInstances: 2, oldestFailedJobCreated: T1 },
        // An older version that the latest-only catalog does not show: not counted in the row.
        { key: 'alpha', version: 1, failedInstances: 50, oldestFailedJobCreated: T0 },
      ],
      'engine-b': [{ key: 'alpha', version: 2, failedInstances: 4, oldestFailedJobCreated: T0 }],
    },
  }
  get.mockImplementation((path: string) => {
    if (path === '/api/triage' && triage === 'error')
      return Promise.resolve({ data: undefined, error: {}, response: { status: 503 } })
    const data =
      path === '/api/triage'
        ? triage
        : {
            countsBounded: false,
            perEngine: {},
            // beta first: the page, not the catalog order, puts the failing key on top.
            definitions: [
              definition('engine-a', 'beta'),
              definition('engine-a', 'alpha'),
              definition('engine-b', 'alpha'),
              definition('engine-a', 'caseFlow', 'CMMN'),
            ],
          }
    return Promise.resolve({ data, error: undefined, response: { status: 200 } })
  })
})

afterEach(() => {
  cleanup()
  get.mockReset()
})

async function open(url = '/definitions') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <DefinitionsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await screen.findAllByRole('link', { name: 'Instances' })
}

function bodyRows(): HTMLElement[] {
  const table = screen.getByRole('table')
  return within(table.querySelector('tbody') as HTMLElement).getAllByRole('row')
}

/** The cell of the row with this definition key under the column with this header. */
function cell(key: string, header: string): HTMLElement | undefined {
  const index = screen
    .getAllByRole('columnheader')
    .findIndex((column) => column.textContent === header)
  const row = bodyRows().find((candidate) => within(candidate).queryByText(key) !== null)
  return index < 0 || row === undefined ? undefined : within(row).getAllByRole('cell')[index]
}

describe('DefinitionsPage failed columns', () => {
  it('lists the most-failing key first by default', async () => {
    await open()
    expect(screen.queryByRole('columnheader', { name: 'Failed' })?.getAttribute('aria-sort')).toBe(
      'descending',
    )
    expect(bodyRows()[0].textContent).toContain('alpha')
  })

  it('links the failed count of the versions shown to the failed search of that key', async () => {
    await open()
    const failed = cell('alpha', 'Failed')
    expect(failed?.textContent).toBe('6')
    expect(failed?.querySelector('a')?.getAttribute('href')).toBe(
      '/search?status=FAILED&definitionKey=alpha',
    )
  })

  it('shows zero as plain text', async () => {
    await open()
    expect(cell('beta', 'Failed')?.textContent).toBe('0')
    expect(cell('beta', 'Failed')?.querySelector('a')).toBeNull()
    expect(cell('beta', 'Oldest failure')?.textContent).toBe('—')
  })

  it('shows the earliest stamp of the versions shown as the oldest failure', async () => {
    await open()
    const stamps = cell('alpha', 'Oldest failure')?.querySelectorAll('time')
    expect(Array.from(stamps ?? []).map((stamp) => stamp.dateTime)).toEqual([T0])
  })

  it('has no failed count for a case definition', async () => {
    await open()
    expect(cell('caseFlow', 'Failed')?.textContent).toBe('—')
    expect(cell('caseFlow', 'Oldest failure')?.textContent).toBe('—')
  })

  it('labels the count a lower bound when the dead-letter scan of an engine was capped', async () => {
    if (triage !== 'error') triage.perEngine['engine-a'] = { ...LEG, deadletterTruncated: true }
    await open()
    expect(cell('alpha', 'Failed')?.textContent).toBe('≥ 6')
    expect(cell('beta', 'Failed')?.textContent).toBe('≥ 0')
  })

  it('shows unknown, not zero, for an engine whose triage leg failed', async () => {
    if (triage !== 'error') {
      triage.perEngine['engine-a'] = { ok: false, deadletterTruncated: false }
      triage.definitionFailures = { 'engine-b': triage.definitionFailures['engine-b'] }
    }
    await open()
    expect(cell('beta', 'Failed')?.textContent).toBe('unknown')
    expect(cell('beta', 'Oldest failure')?.textContent).toBe('unknown')
    // engine-b still answers: its 4 are a floor for the key.
    expect(cell('alpha', 'Failed')?.textContent).toBe('≥ 4')
  })

  it('keeps the catalog usable with unknown in both columns when triage fails', async () => {
    triage = 'error'
    await open()
    expect(bodyRows()).toHaveLength(3)
    expect(cell('alpha', 'Failed')?.textContent).toBe('unknown')
    expect(cell('alpha', 'Oldest failure')?.textContent).toBe('unknown')
  })

  it('asks triage once, never per definition', async () => {
    await open()
    expect(cell('alpha', 'Failed')?.textContent).toBe('6')
    expect(get.mock.calls.filter(([path]) => path === '/api/triage')).toHaveLength(1)
  })

  it('says what the two columns count', async () => {
    await open()
    expect(
      screen.queryByText(
        'Failed = instances with a dead-letter job, for the versions shown. Oldest failure = creation time of the oldest such job.',
      ),
    ).not.toBeNull()
  })

  it('keeps a sort from the URL over the failed-first default', async () => {
    await open('/definitions?sort=key:desc')
    expect(screen.queryByRole('columnheader', { name: 'Key' })?.getAttribute('aria-sort')).toBe(
      'descending',
    )
    expect(bodyRows()[0].textContent).toContain('caseFlow')
  })
})
