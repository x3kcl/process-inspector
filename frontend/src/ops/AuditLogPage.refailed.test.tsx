// @vitest-environment jsdom
// P-13b (#853) at the page: the operations log reads the instance jobs endpoint for every
// accepted retry it shows and feeds the answers into "Copy shift report" — a retry whose
// instance has a dead-letter job now is listed under NEEDS VERIFICATION, one whose read
// failed is counted as not checked.
import { QueryClientProvider, QueryClient } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AuditEntryDto } from '../api/model'
import { AuditLogPage } from './AuditLogPage'

const JOBS_PATH = '/api/instances/{engineId}/{instanceId}/jobs'

function retry(n: number, instanceId: string, ts: string): AuditEntryDto {
  return {
    id: `00000000-0000-0000-0000-00000000000${String(n)}`,
    actor: 'k.meier',
    action: 'retry-job',
    engineId: 'engine-a',
    instanceId,
    ts,
    outcome: 'ok',
    reason: 'stuck after hotfix',
  }
}

// pi-1 is retried twice: one jobs read must answer both rows.
const rows: AuditEntryDto[] = [
  retry(1, 'pi-1', '2026-07-11T01:00:00Z'),
  retry(2, 'pi-2', '2026-07-11T02:00:00Z'),
  retry(3, 'pi-3', '2026-07-11T03:00:00Z'),
  retry(4, 'pi-1', '2026-07-11T04:00:00Z'),
]

const deadLetterByInstance: Record<string, unknown[] | undefined> = {
  'pi-1': [{ id: 'job-1' }],
  'pi-2': [],
}

const getMock = vi.fn((path: string, init?: { params?: { path?: { instanceId?: string } } }) => {
  if (path !== JOBS_PATH) {
    return Promise.resolve({ data: rows, error: undefined, response: { status: 200 } })
  }
  const deadLetter = deadLetterByInstance[init?.params?.path?.instanceId ?? '']
  return Promise.resolve(
    deadLetter === undefined
      ? { data: undefined, error: { detail: 'engine down' }, response: { status: 502 } }
      : { data: { deadLetter }, error: undefined, response: { status: 200 } },
  )
})
vi.mock('../api/client', () => ({
  api: { GET: (...args: [string]) => getMock(...args) as unknown },
  ApiError: class extends Error {},
}))
vi.mock('../api/me', () => ({
  useMe: () => ({ data: { username: 'k.meier' } }),
}))
vi.mock('../api/meta', () => ({
  useTicketUrlTemplate: () => undefined,
}))

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  cleanup()
  getMock.mockClear()
})

const jobsCalls = () =>
  getMock.mock.calls
    .filter(([path]) => path === JOBS_PATH)
    .map(([, init]) => init?.params?.path?.instanceId)

describe('AuditLogPage feeds re-failed retries into the shift report (#853)', () => {
  it('lists a retry whose instance is in dead-letter again under NEEDS VERIFICATION', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    render(
      <MemoryRouter>
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <AuditLogPage />
        </QueryClientProvider>
      </MemoryRouter>,
    )
    const copyButton = await screen.findByRole('button', { name: /Copy shift report/ })
    // Every jobs read has answered (or failed) before the operator copies.
    await waitFor(() => {
      expect(jobsCalls()).toHaveLength(3)
    })
    await waitFor(async () => {
      fireEvent.click(copyButton)
      await Promise.resolve()
      expect(writeText.mock.lastCall?.[0]).toContain('1 re-queued retry not checked')
    })

    const text = writeText.mock.lastCall?.[0] as string
    const [toVerify, other] = text.split('Other actions')
    const linesFor = (part: string, instance: string) =>
      part.split('\n').filter((line) => line.includes(`engine-a:${instance} `))

    expect(linesFor(toVerify, 'pi-1')).toHaveLength(2)
    for (const line of linesFor(toVerify, 'pi-1')) expect(line).toContain('failed again')
    expect(linesFor(other, 'pi-1')).toEqual([])

    expect(linesFor(toVerify, 'pi-2')).toEqual([])
    expect(linesFor(other, 'pi-2')).toHaveLength(1)
    expect(linesFor(other, 'pi-2')[0]).toContain('re-queued')
    expect(linesFor(other, 'pi-2')[0]).not.toContain('failed again')

    // pi-3 could not be read: it stays "re-queued" below and is counted, not guessed.
    expect(linesFor(other, 'pi-3')).toHaveLength(1)
    expect(toVerify).toContain('1 re-queued retry not checked')

    // One read per distinct instance, not per audit row.
    expect([...jobsCalls()].sort()).toEqual(['pi-1', 'pi-2', 'pi-3'])
  })
})
