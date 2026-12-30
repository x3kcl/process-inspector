import type { components } from '../../api/schema'

type TimelineActivity = components['schemas']['TimelineActivity']

/** Where the ↗ badge on a call activity leads. */
export interface ChildLink {
  href: string
  label: string
}

export function collapsedAncestors(_xml: string | undefined): Map<string, string[]> {
  return new Map()
}

export function boxesAround(_ids: string[], _ancestors: Map<string, string[]>): string[] {
  return []
}

export function childLinks(
  _rows: TimelineActivity[],
  _engineId: string,
  _instanceId: string,
): Map<string, ChildLink> {
  return new Map()
}
