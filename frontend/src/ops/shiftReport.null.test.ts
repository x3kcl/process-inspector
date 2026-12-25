// P-20a (#852): the API sends JSON null — not an absent key — for an empty reason or
// ticket. The copied shift report must not print the literal word 'null' for those rows.
import { describe, expect, it } from 'vitest'
import type { AuditEntryDto } from '../api/model'
import { buildShiftReport } from './shiftReport'

const context = {
  actor: 'k.meier',
  sinceIso: '2026-07-10T22:00:00Z',
  nowMs: Date.parse('2026-07-11T06:00:00.000Z'),
}

function entry(partial: Record<string, unknown>): AuditEntryDto {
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

describe('buildShiftReport with wire nulls (#852)', () => {
  it('prints neither "null" nor an empty reason/ticket label for a null reason and ticket', () => {
    const report = buildShiftReport([entry({ reason: null, ticketId: null })], context)

    expect(report).not.toContain('null')
    expect(report).not.toContain('reason:')
    expect(report).not.toContain('ticket:')
    expect(report).toContain('retry-job  engine-a:pi-1')
  })

  it('still prints a reason and a ticket that are present', () => {
    const report = buildShiftReport(
      [entry({ reason: 'INC-1 cleanup', ticketId: 'OPS-7' })],
      context,
    )

    expect(report).toContain('reason: INC-1 cleanup')
    expect(report).toContain('ticket: OPS-7')
  })

  it('prints the one that is present when only the other is null', () => {
    const report = buildShiftReport([entry({ reason: 'INC-1 cleanup', ticketId: null })], context)

    expect(report).toContain('reason: INC-1 cleanup')
    expect(report).not.toContain('ticket:')
    expect(report).not.toContain('null')
  })
})
