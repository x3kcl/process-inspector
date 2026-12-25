// "Copy for ticket" (SPEC §4 Stage 2): composite ID, definition+version, status, error class,
// exception first line, deepest cause, failing activity, failure time, deep link — one click,
// plain text. Timestamps stay
// as the wire ISO strings: a ticket crosses timezones, so ambiguity is a bug.
import type { InstanceDetail } from '../api/model'

export function buildTicketText(
  vitals: InstanceDetail,
  compositeId: string,
  deepLink: string,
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

  lines.push(`Link: ${deepLink}`)
  return lines.join('\n')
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
