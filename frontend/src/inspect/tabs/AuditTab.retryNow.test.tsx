// @vitest-environment jsdom
// #1000: the instance's Audit tab says beside "re-queued" whether the step failed again. All
// rows are of one instance, so one jobs read answers them all.
import { QueryClientProvider, QueryClient } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuditEntryDto, InstanceJobs } from '../../api/model'
import AuditTab from './AuditTab'

const fetchJobs = vi.hoisted(() => vi.fn<() => Promise<InstanceJobs>>())

function row(id: string, action: string): AuditEntryDto {
  return {
    id,
    actor: 'k.meier',
    action,
    engineId: 'engine-a',
    instanceId: 'pi-1',
    ts: '2026-12-26T05:00:00Z',
    outcome: 'ok',
  }
}

vi.mock('../../api/queries', () => ({
  fetchInstanceAudit: () =>
    Promise.resolve([row('1', 'retry-job'), row('2', 'retry-job'), row('3', 'suspend')]),
  fetchInstanceNotes: () => Promise.resolve([]),
  createInstanceNote: vi.fn(),
  fetchInstanceJobs: fetchJobs,
}))
vi.mock('../../api/meta', () => ({ useTicketUrlTemplate: () => undefined }))

beforeEach(() => {
  fetchJobs.mockReset()
})
afterEach(cleanup)

async function outcomes(): Promise<(string | null)[]> {
  const table = await screen.findByRole('table')
  return within(table)
    .getAllByRole('row')
    .slice(1)
    .map((tr) => within(tr).getAllByRole('cell')[3].textContent)
}

function open() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuditTab engineId="engine-a" instanceId="pi-1" />
    </QueryClientProvider>,
  )
}

describe('Audit tab: what became of a re-queued step (#1000)', () => {
  it('says failed again when the instance has a dead-letter job now, from one read', async () => {
    fetchJobs.mockResolvedValue({ deadLetter: [{ id: 'job-1' }] })
    open()

    await waitFor(async () => {
      expect(await outcomes()).toEqual([
        're-queued · failed again',
        're-queued · failed again',
        'done',
      ])
    })
    expect(fetchJobs).toHaveBeenCalledTimes(1)
  })

  it('says there is no dead-letter job when the step did not fail again', async () => {
    fetchJobs.mockResolvedValue({ deadLetter: [] })
    open()

    await waitFor(async () => {
      expect((await outcomes())[0]).toBe('re-queued · no dead-letter job now')
    })
  })

  it('says it could not check when the engine does not answer', async () => {
    fetchJobs.mockRejectedValue(new Error('engine down'))
    open()

    await waitFor(async () => {
      expect((await outcomes())[0]).toBe('re-queued · could not check')
    })
  })
})
