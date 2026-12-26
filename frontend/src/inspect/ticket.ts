// "Copy for ticket" (SPEC §4 Stage 2): composite ID, definition+version, status, error class,
// exception first line, deepest cause, failing activity, failure time, latest note, last actions
// (R-AUD-06), deep link — one click, plain text. Timestamps stay
// as the wire ISO strings: a ticket crosses timezones, so ambiguity is a bug.
import type { AuditEntryDto, InstanceDetail, NoteDto } from '../api/model'
import { auditOutcomeView } from '../ops/outcome'

const MAX_ACTIONS = 3
const MAX_NOTE_LENGTH = 300

/** Notes and audit rows, newest first as the BFF sends them; undefined = could not be read. */
export interface TicketHistory {
  notes: NoteDto[] | undefined
  actions: AuditEntryDto[] | undefined
}

export function buildTicketText(
  vitals: InstanceDetail,
  compositeId: string,
  deepLink: string,
  history?: TicketHistory,
): string {
  const lines: string[] = [`Instance: ${compositeId}`]

  const definition = vitals.definitionName ?? vitals.definitionKey ?? vitals.processDefinitionId
  if (definition !== undefined) {
    const version =
      vitals.definitionVersion !== undefined ? ` v${String(vitals.definitionVersion)}` : ''
    lines.push(`Definition: ${definition}${version}`)
  }

  if (vitals.status !== undefined) lines.push(`Status: ${vitals.status}`)

  if (vitals.businessKey !== undefined && vitals.businessKey !== '') {
    lines.push(`Business key: ${vitals.businessKey}`)
  }

  const whyStuck = vitals.whyStuck
  if (whyStuck?.exceptionClass != null) lines.push(`Error class: ${whyStuck.exceptionClass}`)

  const exception = whyStuck?.exceptionFirstLine
  if (exception !== undefined) lines.push(`Exception: ${firstLine(exception)}`)

  const cause = distinctRootCause(whyStuck)
  if (cause !== undefined) lines.push(`Caused by: ${cause}`)

  if (whyStuck?.failingActivityId != null) {
    lines.push(`Failing activity: ${whyStuck.failingActivityId}`)
  }

  const failureTime = vitals.whyStuck?.failureTime
  if (failureTime !== undefined) lines.push(`Last failure: ${failureTime}`)

  if (history !== undefined) lines.push(...historyLines(history))

  lines.push(`Link: ${deepLink}`)
  return lines.join('\n')
}

/**
 * R-AUD-06: the latest note and one line of actions. A ticket leaves the tool, so an action is its
 * name, outcome, actor and time only: payload, engine answer and typed reason stay in the audit.
 */
function historyLines({ notes, actions }: TicketHistory): string[] {
  const lines: string[] = []
  if (notes === undefined) lines.push('Latest note: could not be read')
  else if (notes.length > 0) {
    const [{ body, author, ts }] = notes
    const text = (body ?? '').replace(/\s+/g, ' ').trim()
    const shown = text.length > MAX_NOTE_LENGTH ? `${text.slice(0, MAX_NOTE_LENGTH)}…` : text
    lines.push(`Latest note: ${shown} ${signature(author, ts)}`)
  }

  if (actions === undefined) lines.push('Actions taken: could not be read')
  else {
    // Showing a masked value is audited too, but it changes nothing on the instance.
    const corrective = actions.filter((entry) => entry.action !== 'reveal-variable')
    if (corrective.length > 0) {
      const latest = corrective.length > MAX_ACTIONS ? ` (latest ${String(MAX_ACTIONS)})` : ''
      const list = corrective
        .slice(0, MAX_ACTIONS)
        .map(({ action, outcome, httpStatus, ...by }) => {
          const verdict = auditOutcomeView(action, outcome, httpStatus).label
          return `${action ?? 'action'}: ${verdict} ${signature(by.actor, by.ts)}`
        })
      lines.push(`Actions taken${latest}: ${list.join('; ')}`)
    }
  }
  return lines
}

function signature(who: string | undefined, ts: string | undefined): string {
  return `(${who ?? 'unknown'}, ${ts ?? 'time unknown'})`
}

/**
 * The deepest cause when it says more than the exception line (#961). A one-level failure
 * repeats it: the job row carries the bare message, the stacktrace head the class in front.
 * Jackson sends null where the type says undefined.
 */
export function distinctRootCause(whyStuck: InstanceDetail['whyStuck']): string | undefined {
  const cause = whyStuck?.rootCause
  if (cause == null) return undefined
  const message = whyStuck?.exceptionFirstLine
  if (message == null) return cause
  const line = firstLine(message).trim()
  return cause === line || cause.endsWith(`: ${line}`) ? undefined : cause
}

function firstLine(text: string): string {
  const newline = text.indexOf('\n')
  return newline < 0 ? text : text.slice(0, newline)
}

/**
 * Copy-for-ticket when the page itself errored (usability W1#6, R-AUD-04): there are no vitals
 * to quote, but the composite id, the error sentence — which carries the quotable request ID,
 * appended by ApiError — and the deep link are exactly what support needs.
 */
export function buildErrorTicketText(
  compositeId: string,
  errorMessage: string,
  deepLink: string,
): string {
  return [`Instance: ${compositeId}`, `Error: ${errorMessage}`, `Link: ${deepLink}`].join('\n')
}
