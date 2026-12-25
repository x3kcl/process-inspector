// The Ops log time window (#909): the filters and the URL hold UTC ISO instants; the form shows
// them as a local date + time pair (house ruling #118: never datetime-local).
export interface WindowParts {
  date: string
  time: string
}

export interface WindowErrors {
  since?: string
  until?: string
}

// What the backend binds as an Instant. Date.parse alone is too lenient ("2026" parses).
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/
// A time typed before its date: kept in the draft so the input does not lose it; never valid.
const TIME_ONLY = /^T(\d{2}:\d{2})$/

const pad = (n: number) => String(n).padStart(2, '0')

/** now − hours, as the UTC ISO the `since` filter expects. */
export function quickRangeIso(hours: number, nowMs: number): string {
  return new Date(nowMs - hours * 3_600_000).toISOString()
}

/** The local date and time (to the minute) of an instant; empty parts for anything else. */
export function isoToParts(value: string): WindowParts {
  const timeOnly = TIME_ONLY.exec(value)
  if (timeOnly !== null) return { date: '', time: timeOnly[1] }
  const parsed = new Date(value)
  if (!INSTANT.test(value) || Number.isNaN(parsed.getTime())) return { date: '', time: '' }
  return {
    date: `${String(parsed.getFullYear())}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`,
    time: `${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`,
  }
}

/** Local date + time as UTC ISO; a date alone is local midnight; nothing is ''. */
export function partsToIso({ date, time }: WindowParts): string {
  if (date === '') return time === '' ? '' : `T${time}`
  const parsed = new Date(`${date}T${time === '' ? '00:00' : time}`)
  return Number.isNaN(parsed.getTime()) ? `${date}T${time}` : parsed.toISOString()
}

function boundError(name: string, value: string): string | undefined {
  if (value === '') return undefined
  if (TIME_ONLY.test(value)) return `${name} needs a date`
  return INSTANT.test(value) && !Number.isNaN(Date.parse(value))
    ? undefined
    : `${name} is not a valid date and time`
}

/** One message per bad bound; {} when the window can be sent. Until must be after Since. */
export function validateWindow(since: string, until: string): WindowErrors {
  const errors: WindowErrors = {}
  const sinceError = boundError('Since', since)
  const untilError = boundError('Until', until)
  if (sinceError !== undefined) errors.since = sinceError
  if (untilError !== undefined) errors.until = untilError
  else if (until !== '' && since !== '' && sinceError === undefined) {
    if (Date.parse(until) <= Date.parse(since)) errors.until = 'Until must be after Since'
  }
  return errors
}
