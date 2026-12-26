// @vitest-environment jsdom
// #1000: "re-queued" is what the retry call answered. Next to it the log says what the engine
// says now: failed again, no dead-letter job, or that nobody could check. The reads are bounded.
import { QueryClientProvider, QueryClient } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AuditEntryDto } from '../api/model'
import { AuditLogPage } from './AuditLogPage'

const JOBS_PATH = '/api/instances/{engineId}/{instanceId}/jobs'

let rows: AuditEntryDto[] = []
/** The dead-letter lane per instance; undefined = the engine does not answer. */
let deadLetter: Record<string, unknown[] | undefined> = {}

const getMock = vi.fn((path: string, init?: { params?: { path?: { instanceId?: string } } }) => {
  if (path !== JOBS_PATH) return Promise.resolve({ data: rows, response: { status: 200 } })
  const lane = deadLetter[init?.params?.path?.instanceId ?? '']
  return Promise.resolve(
    lane === undefined
      ? { data: undefined, error: { detail: 'engine down' }, response: { status: 502 } }
      : { data: { deadLetter: lane }, error: undefined, response: { status: 200 } },
  )
})
vi.mock('../api/client', () => ({
  api: { GET: (...args: [string]) => getMock(...args) as unknown },
  ApiError: class extends Error {},
}))
vi.mock('../api/me', () => ({ useMe: () => ({ data: { username: 'k.meier' } }) }))
vi.mock('../api/meta', () => ({ useTicketUrlTemplate: () => undefined }))
// jsdom has no layout, so AG Grid draws no cells there: render the Outcome column of every row.
vi.mock('ag-grid-react', () => ({
  AgGridReact: (props: {
    rowData: AuditEntryDto[]
    columnDefs: { field?: string; cellRenderer: (p: { data: AuditEntryDto }) => ReactNode }[]
  }) => (
    <ul>
      {props.rowData.map((data) => (
        <li key={data.id} aria-label={data.id}>
          {props.columnDefs.find((c) => c.field === 'outcome')?.cellRenderer({ data })}
        </li>
      ))}
    </ul>
  ),
}))

afterEach(() => {
  cleanup()
  getMock.mockClear()
})

function row(id: string, partial: Partial<AuditEntryDto> = {}): AuditEntryDto {
  return {
    id,
    actor: 'k.meier',
    action: 'retry-job',
    engineId: 'engine-a',
    instanceId: `pi-${id}`,
    ts: '2026-12-26T05:00:00Z',
    outcome: 'ok',
    ...partial,
  }
}

async function open(log: AuditEntryDto[], lanes: typeof deadLetter) {
  rows = log
  deadLetter = lanes
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient()}>
        <AuditLogPage />
      </QueryClientProvider>
    </MemoryRouter>,
  )
  await screen.findAllByRole('listitem')
}

const outcomeOf = (id: string) => screen.getByRole('listitem', { name: id }).textContent
const jobsReads = () => getMock.mock.calls.filter(([path]) => path === JOBS_PATH).length

describe('operations log: what became of a re-queued step (#1000)', () => {
  it('says failed again, no dead-letter job, or could not check, beside the audited outcome', async () => {
    await open([row('again'), row('fine'), row('down'), row('refused', { outcome: 'failed' })], {
      'pi-again': [{ id: 'job-1' }],
      'pi-fine': [],
    })

    await waitFor(() => {
      expect(outcomeOf('again')).toBe('re-queued · failed again')
    })
    await waitFor(() => {
      expect(outcomeOf('down')).toBe('re-queued · could not check')
    })
    expect(outcomeOf('fine')).toBe('re-queued · no dead-letter job now')
    // Only an accepted retry is asked about; a refused one has nothing to follow up.
    expect(outcomeOf('refused')).toBe('failed')
    expect(jobsReads()).toBe(3)
  })

  it('reads at most 20 instances and says so on the rows beyond', async () => {
    const ids = Array.from({ length: 21 }, (_, i) => String(i))
    await open(
      ids.map((id) => row(id)),
      Object.fromEntries(ids.map((id) => [`pi-${id}`, []])),
    )

    await waitFor(() => {
      expect(outcomeOf('19')).toBe('re-queued · no dead-letter job now')
    })
    expect(outcomeOf('20')).toBe('re-queued · not checked')
    expect(jobsReads()).toBe(20)
  })

  it('checks again on demand, because a step can fail after the page was opened', async () => {
    await open([row('1')], { 'pi-1': [] })
    await waitFor(() => {
      expect(outcomeOf('1')).toBe('re-queued · no dead-letter job now')
    })

    deadLetter = { 'pi-1': [{ id: 'job-1' }] }
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))

    await waitFor(() => {
      expect(outcomeOf('1')).toBe('re-queued · failed again')
    })
    // An engine that stops answering must not leave the old answer standing.
    deadLetter = {}
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    await waitFor(() => {
      expect(outcomeOf('1')).toBe('re-queued · could not check')
    })
  })

  it('offers no check when the log holds no accepted retry', async () => {
    await open([row('s', { action: 'suspend' })], {})

    expect(outcomeOf('s')).toBe('done')
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull()
    expect(jobsReads()).toBe(0)
  })
})
