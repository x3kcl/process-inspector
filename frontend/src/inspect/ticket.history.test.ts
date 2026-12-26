// #999 (R-AUD-06): the ticket carries the latest note and the last actions done in the tool, each
// with outcome, actor and time. Bounded, and never a payload, an engine answer or a typed reason.
import { describe, expect, it } from 'vitest'
import type { AuditEntryDto, InstanceDetail, NoteDto } from '../api/model'
import { buildTicketText } from './ticket'

const VITALS: InstanceDetail = { status: 'FAILED' }
const LINK = 'https://x/inspect/e/1'

const note = (body: string, minute: number): NoteDto => ({
  author: 'rita',
  body,
  ts: `2026-07-06T14:0${String(minute)}:00Z`,
})
const entry = (action: string, outcome: string, minute: number): AuditEntryDto => ({
  action,
  actor: 'omar',
  outcome,
  ts: `2026-07-06T15:0${String(minute)}:00Z`,
})
const lines = (notes: NoteDto[] | undefined, actions: AuditEntryDto[] | undefined) =>
  buildTicketText(VITALS, 'e:1', LINK, { notes, actions }).split('\n')

describe('buildTicketText with notes and actions (#999)', () => {
  it('adds the latest note and one line of actions, newest first, before the link', () => {
    expect(
      lines(
        [note('do NOT retry — double-books', 9), note('older', 1)],
        [{ ...entry('retry-job', 'failed', 5), httpStatus: 409 }, entry('suspend', 'ok', 2)],
      ),
    ).toEqual([
      'Instance: e:1',
      'Status: FAILED',
      'Latest note: do NOT retry — double-books (rita, 2026-07-06T14:09:00Z)',
      'Actions taken: retry-job: failed · HTTP 409 (omar, 2026-07-06T15:05:00Z); suspend: done (omar, 2026-07-06T15:02:00Z)',
      `Link: ${LINK}`,
    ])
  })

  it('is as before when the instance has neither', () => {
    expect(lines([], [])).toEqual(['Instance: e:1', 'Status: FAILED', `Link: ${LINK}`])
  })

  it('names the last three actions and says that these are the latest', () => {
    const three = [entry('a', 'ok', 4), entry('b', 'ok', 3), entry('c', 'ok', 2)]
    const at = (minute: number) => `(omar, 2026-07-06T15:0${String(minute)}:00Z)`
    const list = `a: done ${at(4)}; b: done ${at(3)}; c: done ${at(2)}`

    expect(lines([], three)[2]).toBe(`Actions taken: ${list}`)
    expect(lines([], [...three, entry('d', 'ok', 1)])[2]).toBe(`Actions taken (latest 3): ${list}`)
  })

  it('keeps a note on one line and cuts it after 300 characters', () => {
    expect(lines([note('first\n\n  second', 1)], [])[2]).toBe(
      'Latest note: first second (rita, 2026-07-06T14:01:00Z)',
    )
    expect(lines([note('x'.repeat(300), 1)], [])[2]).toContain(`${'x'.repeat(300)} (rita`)
    expect(lines([note('x'.repeat(301), 1)], [])[2]).toContain(`: ${'x'.repeat(300)}… (rita`)
  })

  it('leaves out payload, engine answer, reason and the reading of a masked value', () => {
    const action: AuditEntryDto = {
      ...entry('edit-variable', 'ok', 5),
      payload: '{"new":"s3cret-payload"}',
      responseSnippet: 's3cret-answer',
      reason: 's3cret-reason',
    }
    const text = lines([], [entry('reveal-variable', 'ok', 6), action]).join('\n')

    expect(text).toContain('Actions taken: edit-variable: done (omar, 2026-07-06T15:05:00Z)')
    expect(text).not.toContain('s3cret')
    expect(text).not.toContain('reveal-variable')
  })

  it('says so when notes or actions could not be read, never silence', () => {
    expect(lines(undefined, undefined).slice(2, 4)).toEqual([
      'Latest note: could not be read',
      'Actions taken: could not be read',
    ])
  })
})
