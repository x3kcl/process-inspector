// #909: the pure rules of the Ops log time window. Expected values are computed with Date,
// never with a hard-coded zone.
import { describe, expect, it } from 'vitest'
import { isoToParts, partsToIso, quickRangeIso, validateWindow } from './logWindow'

const NOW = Date.UTC(2026, 6, 11, 12, 0, 0)

describe('quickRangeIso', () => {
  it.each([
    [1, '2026-07-11T11:00:00.000Z'],
    [24, '2026-07-10T12:00:00.000Z'],
    [168, '2026-07-04T12:00:00.000Z'],
  ])('%i h before now is %s', (hours, expected) => {
    expect(quickRangeIso(hours, NOW)).toBe(expected)
  })
})

describe('isoToParts / partsToIso', () => {
  it('round-trips an instant through the local date and time', () => {
    const iso = new Date(2026, 6, 11, 9, 30).toISOString()
    expect(isoToParts(iso)).toEqual({ date: '2026-07-11', time: '09:30' })
    expect(partsToIso({ date: '2026-07-11', time: '09:30' })).toBe(iso)
  })

  it('pads single-digit months, days, hours and minutes', () => {
    expect(isoToParts(new Date(2026, 0, 2, 3, 4).toISOString())).toEqual({
      date: '2026-01-02',
      time: '03:04',
    })
  })

  it('reads a date without a time as local midnight', () => {
    expect(partsToIso({ date: '2026-07-11', time: '' })).toBe(new Date(2026, 6, 11).toISOString())
  })

  it('maps the empty filter to empty parts and back', () => {
    expect(isoToParts('')).toEqual({ date: '', time: '' })
    expect(partsToIso({ date: '', time: '' })).toBe('')
  })

  it('shows empty parts for a value that is no instant', () => {
    expect(isoToParts('yesterday')).toEqual({ date: '', time: '' })
  })

  it('keeps a time typed before its date, as a value that does not validate', () => {
    const timeOnly = partsToIso({ date: '', time: '10:00' })
    expect(isoToParts(timeOnly)).toEqual({ date: '', time: '10:00' })
    expect(validateWindow(timeOnly, '')).toEqual({ since: 'Since needs a date' })
    expect(validateWindow('', timeOnly)).toEqual({ until: 'Until needs a date' })
  })
})

describe('validateWindow', () => {
  const SINCE = '2026-08-09T10:00:00.000Z'

  it('accepts an open window on both sides', () => {
    expect(validateWindow('', '')).toEqual({})
  })

  it('accepts one bound alone, with or without milliseconds', () => {
    expect(validateWindow('2026-08-09T10:00:00Z', '')).toEqual({})
    expect(validateWindow('', SINCE)).toEqual({})
  })

  it('refuses a since that is no instant', () => {
    expect(validateWindow('yesterday', '')).toEqual({ since: 'Since is not a valid date and time' })
  })

  it('refuses what Date would parse but the backend would not', () => {
    expect(validateWindow('2026', '')).toEqual({ since: 'Since is not a valid date and time' })
    expect(validateWindow('2026-08-09', '')).toEqual({
      since: 'Since is not a valid date and time',
    })
  })

  it('refuses an until that is no instant', () => {
    expect(validateWindow('', 'soon')).toEqual({ until: 'Until is not a valid date and time' })
  })

  it('reports both bounds when both are bad', () => {
    expect(validateWindow('yesterday', 'soon')).toEqual({
      since: 'Since is not a valid date and time',
      until: 'Until is not a valid date and time',
    })
  })

  it('refuses an until before since', () => {
    expect(validateWindow(SINCE, '2026-08-09T09:59:59.999Z')).toEqual({
      until: 'Until must be after Since',
    })
  })

  it('refuses an until equal to since', () => {
    expect(validateWindow(SINCE, SINCE)).toEqual({ until: 'Until must be after Since' })
  })

  it('accepts an until one millisecond after since', () => {
    expect(validateWindow(SINCE, '2026-08-09T10:00:00.001Z')).toEqual({})
  })

  it('compares instants, not strings, across offsets', () => {
    expect(validateWindow('2026-08-09T10:00:00Z', '2026-08-09T11:30:00+02:00')).toEqual({
      until: 'Until must be after Since',
    })
  })
})
