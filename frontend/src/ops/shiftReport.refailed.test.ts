// P-13b (#853): a retry whose instance sits in dead-letter again must not hand over as
// "re-queued" under Other actions — the next shift would read it as fixed. The report takes
// the set of re-failed audit ids and lists those rows under NEEDS VERIFICATION; retries
// nobody could check (cap, engine down, still loading) are counted, never shown as verified.
import { describe, expect, it } from 'vitest'
import type { AuditEntryDto } from '../api/model'
import { classifyRetries, REFAILED_CHECK_CAP, retryKey, retryTargets } from './refailedRetries'
import { buildShiftReport } from './shiftReport'

const context = {
  actor: 'k.meier',
  sinceIso: '2026-07-10T22:00:00Z',
  nowMs: Date.parse('2026-07-11T06:00:00.000Z'),
}

function entry(partial: Partial<AuditEntryDto>): AuditEntryDto {
  return {
    actor: 'k.meier',
    action: 'retry-job',
    engineId: 'engine-a',
    instanceId: 'pi-1',
    outcome: 'ok',
    ts: '2026-07-11T05:00:00Z',
    ...partial,
  }
}

const refailedRow = entry({ id: 'a-1', instanceId: 'pi-1', ts: '2026-07-11T02:00:00Z' })
const cleanRow = entry({ id: 'a-2', instanceId: 'pi-2', ts: '2026-07-11T03:00:00Z' })
const suspendRow = entry({ id: 'a-3', action: 'suspend', instanceId: 'pi-3' })

function sections(report: string): { verification: string; other: string } {
  const otherAt = report.indexOf('Other actions (chronological)')
  return {
    verification: report.slice(report.indexOf('NEEDS VERIFICATION'), otherAt),
    other: report.slice(otherAt),
  }
}

describe('buildShiftReport with re-failed retries (#853)', () => {
  it('lists a re-failed retry under NEEDS VERIFICATION with "failed again", not under Other', () => {
    const report = buildShiftReport([refailedRow, cleanRow, suspendRow], context, new Set(['a-1']))

    const { verification, other } = sections(report)
    expect(verification).toContain('engine-a:pi-1')
    expect(verification).toContain('failed again')
    expect(verification).toContain('dead-letter job now')
    expect(other).not.toContain('engine-a:pi-1')
  })

  it('leaves a retry that is not in the set under Other as re-queued', () => {
    const report = buildShiftReport([refailedRow, cleanRow, suspendRow], context, new Set(['a-1']))

    const { verification, other } = sections(report)
    expect(other).toContain('retry-job  engine-a:pi-2 — re-queued')
    expect(other).toContain('engine-a:pi-3')
    expect(verification).not.toContain('engine-a:pi-2')
    expect(other).not.toContain('failed again')
  })

  it('gives the same text for an empty set as for no set at all', () => {
    const rows = [refailedRow, cleanRow, suspendRow]

    expect(buildShiftReport(rows, context, new Set())).toBe(buildShiftReport(rows, context))
    expect(buildShiftReport(rows, context)).not.toContain('failed again')
  })

  it('states how many retries were not checked, and says nothing when all were', () => {
    const rows = [refailedRow, cleanRow]

    const report = buildShiftReport(rows, { ...context, uncheckedRetries: 3 }, new Set())
    expect(sections(report).verification).toContain('3 re-queued retries not checked')
    expect(buildShiftReport(rows, { ...context, uncheckedRetries: 1 })).toContain(
      '1 re-queued retry not checked',
    )
    expect(buildShiftReport(rows, { ...context, uncheckedRetries: 0 })).toBe(
      buildShiftReport(rows, context),
    )
  })
})

describe('retryTargets (#853: which instances get a jobs read)', () => {
  it('takes successful single retry-job rows only, one target per engine+instance', () => {
    const targets = retryTargets([
      refailedRow,
      entry({ id: 'a-9', instanceId: 'pi-1', ts: '2026-07-11T04:00:00Z' }),
      entry({ id: 'b-1', engineId: 'engine-b', instanceId: 'pi-1' }),
      suspendRow,
      entry({ id: 'a-4', instanceId: 'pi-4', outcome: 'unknown' }),
      entry({ id: 'a-5', instanceId: 'pi-5', outcome: 'failed' }),
      entry({ id: 'a-6', action: 'bulk:retry-job', instanceId: undefined }),
    ])

    expect(targets).toEqual([
      { engineId: 'engine-a', instanceId: 'pi-1' },
      { engineId: 'engine-b', instanceId: 'pi-1' },
    ])
  })

  it('reads at most REFAILED_CHECK_CAP instances: 20 of 20, 20 of 21', () => {
    const rows = (count: number) =>
      Array.from({ length: count }, (_, i) =>
        entry({ id: `a-${String(i)}`, instanceId: `pi-${String(i)}` }),
      )

    expect(REFAILED_CHECK_CAP).toBe(20)
    expect(retryTargets(rows(19))).toHaveLength(19)
    expect(retryTargets(rows(20))).toHaveLength(20)
    expect(retryTargets(rows(21))).toHaveLength(20)
    expect(retryTargets(rows(21)).at(-1)).toEqual({ engineId: 'engine-a', instanceId: 'pi-19' })
  })
})

describe('classifyRetries (#853: jobs answers → re-failed ids and the unchecked count)', () => {
  const rows = [
    refailedRow,
    entry({ id: 'a-9', instanceId: 'pi-1', ts: '2026-07-11T04:00:00Z' }),
    cleanRow,
    entry({ id: 'a-7', instanceId: 'pi-7' }),
    suspendRow,
  ]

  it('marks every retry row of an instance with a dead-letter job, none of a clean one', () => {
    const check = classifyRetries(
      rows,
      new Map([
        [retryKey('engine-a', 'pi-1'), true],
        [retryKey('engine-a', 'pi-2'), false],
        [retryKey('engine-a', 'pi-7'), false],
      ]),
    )

    expect([...check.refailed].sort()).toEqual(['a-1', 'a-9'])
    expect(check.unchecked).toBe(0)
  })

  it('counts a retry row without an answer (cap, engine down, loading) as unchecked', () => {
    const check = classifyRetries(rows, new Map([[retryKey('engine-a', 'pi-2'), false]]))

    expect([...check.refailed]).toEqual([])
    expect(check.unchecked).toBe(3)
  })

  it('does not mix up the same instance id on two engines', () => {
    const check = classifyRetries(
      [refailedRow, entry({ id: 'b-1', engineId: 'engine-b', instanceId: 'pi-1' })],
      new Map([
        [retryKey('engine-a', 'pi-1'), false],
        [retryKey('engine-b', 'pi-1'), true],
      ]),
    )

    expect([...check.refailed]).toEqual(['b-1'])
  })

  it('has nothing to say about a log without retries', () => {
    const check = classifyRetries([suspendRow], new Map())

    expect([...check.refailed]).toEqual([])
    expect(check.unchecked).toBe(0)
  })
})
