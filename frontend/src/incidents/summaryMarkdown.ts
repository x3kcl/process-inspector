// "Copy summary" (P-72): one error class as a Markdown block for a ticket or a chat.
import type { ErrorGroup, IncidentSummary } from '../api/model'

// Stub: returns nothing yet (the arguments are used so the signature is fixed).
export function incidentSummaryMarkdown(incident: IncidentSummary, deepLink: string): string {
  return (incident.signatureHash ?? deepLink).slice(0, 0)
}

export function groupSummaryMarkdown(
  group: ErrorGroup,
  deepLink: string,
  lowerBound = false,
): string {
  return (group.signatureHash ?? deepLink).slice(0, lowerBound ? 0 : 0)
}
