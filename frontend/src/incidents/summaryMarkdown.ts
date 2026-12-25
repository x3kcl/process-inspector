// "Copy summary" (P-72): one error class as a Markdown block for a ticket or a chat.
// Pure and deterministic: engines sorted by id, timestamps as the wire ISO strings (a ticket
// crosses timezones, same reasoning as inspect/ticket.ts). Only the NORMALIZED message is
// quoted — the raw sample can carry ids and personal data and must not leave the page here.
import type { ErrorGroup, IncidentSummary } from '../api/model'

type CountsByEngine = Record<string, Record<string, number>> | undefined

export function incidentSummaryMarkdown(incident: IncidentSummary, deepLink: string): string {
  const lines = head('Incident', incident.exceptionClass, incident.normalizedMessage)
  lines.push(`- State: ${incident.state ?? 'unknown'}`)
  lines.push(
    `- Total: ${incident.lastTruncated === true ? '≥ ' : ''}${String(incident.lastTotal ?? 0)}`,
  )
  pushOptional(lines, 'Engines', enginesLine(incident.countsByEngine))
  pushOptional(lines, 'First seen', incident.firstSeen)
  pushOptional(lines, 'Last seen', incident.lastSeen)
  pushOptional(lines, 'Signature', incident.signatureHash)
  lines.push(`- Link: ${deepLink}`)
  return lines.join('\n')
}

export function groupSummaryMarkdown(
  group: ErrorGroup,
  deepLink: string,
  lowerBound = false,
): string {
  const lines = head('Error group', group.exceptionClass, group.normalizedMessage)
  const lanes =
    group.deadLetterCount !== undefined || group.retryingCount !== undefined
      ? ` (dead-letter ${String(group.deadLetterCount ?? 0)}, retrying ${String(group.retryingCount ?? 0)})`
      : ''
  lines.push(`- Total: ${lowerBound ? '≥ ' : ''}${String(group.total ?? 0)}${lanes}`)
  pushOptional(lines, 'Engines', enginesLine(group.countsByEngine))
  pushOptional(lines, 'Signature', group.signatureHash)
  lines.push(`- Link: ${deepLink}`)
  return lines.join('\n')
}

function head(kind: string, exceptionClass: string | undefined, message: string | undefined) {
  const title =
    exceptionClass !== undefined ? `## ${kind}: ${escape(exceptionClass)}` : `## ${kind}`
  return [title, '', message !== undefined ? escape(message) : '(no message)', '']
}

function pushOptional(lines: string[], label: string, value: string | undefined) {
  if (value !== undefined && value !== '') lines.push(`- ${label}: ${value}`)
}

function enginesLine(counts: CountsByEngine): string | undefined {
  const entries = Object.entries(counts ?? {}).sort((a, b) => (a[0] < b[0] ? -1 : 1))
  if (entries.length === 0) return undefined
  return entries
    .map(([engineId, byDefinition]) => {
      const sum = Object.values(byDefinition).reduce((acc, n) => acc + n, 0)
      return `${escape(engineId)} ${String(sum)}`
    })
    .join(', ')
}

/**
 * Keeps a message from breaking a table cell, opening a code span, or rendering as a heading or
 * emphasis (the backend normalizer writes '#' for every literal, so '# …' lines are common); one
 * line only.
 */
function escape(text: string): string {
  return text.replace(/[\\`|#*_]/g, '\\$&').replace(/\s*[\r\n]+\s*/g, ' ')
}
