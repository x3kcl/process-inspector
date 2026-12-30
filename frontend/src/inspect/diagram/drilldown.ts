import type { TimelineActivity } from '../../api/model'

/** Where the ↗ badge on a call activity leads. */
export interface ChildLink {
  href: string
  label: string
}

const SUB_PROCESS_TAGS = ['subProcess', 'transaction', 'adHocSubProcess']

/**
 * Activity or flow id → the collapsed sub-processes around it, outermost first; ids drawn on the
 * main plane are absent. A sub-process counts as collapsed exactly when bpmn-js draws it on a
 * plane of its own: its shape is not marked `isExpanded="true"`.
 */
export function collapsedAncestors(xml: string | undefined): Map<string, string[]> {
  const ancestors = new Map<string, string[]>()
  if (xml === undefined || xml === '') return ancestors
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length > 0) return ancestors
  const collapsed = new Set<string | null>()
  for (const shape of Array.from(doc.getElementsByTagNameNS('*', 'BPMNShape'))) {
    if (shape.getAttribute('isExpanded') !== 'true')
      collapsed.add(shape.getAttribute('bpmnElement'))
  }
  const visit = (parent: Element, around: string[]) => {
    for (const element of Array.from(parent.children)) {
      const id = element.getAttribute('id')
      if (id !== null && around.length > 0) ancestors.set(id, around)
      const box = id !== null && SUB_PROCESS_TAGS.includes(element.localName) && collapsed.has(id)
      visit(element, box ? [...around, id] : around)
    }
  }
  visit(doc.documentElement, [])
  return ancestors
}

/** The collapsed boxes that hide at least one of `ids`, each once. */
export function boxesAround(ids: string[], ancestors: Map<string, string[]>): string[] {
  return [...new Set(ids.flatMap((id) => ancestors.get(id) ?? []))]
}

/** Call activity id → its child instance, or the Hierarchy tab when it started several. */
export function childLinks(
  rows: TimelineActivity[],
  engineId: string,
  instanceId: string,
): Map<string, ChildLink> {
  const children = new Map<string, Set<string>>()
  for (const { activityId, calledProcessInstanceId } of rows) {
    if (activityId === undefined || calledProcessInstanceId === undefined) continue
    children.set(activityId, (children.get(activityId) ?? new Set()).add(calledProcessInstanceId))
  }
  return new Map(
    [...children].map(([activityId, ids]) => {
      const [first = ''] = ids
      return [
        activityId,
        ids.size === 1
          ? { href: `/inspect/${engineId}/${first}`, label: `Open child instance ${first}` }
          : {
              href: `/inspect/${engineId}/${instanceId}?tab=hierarchy`,
              label: `${String(ids.size)} child instances: open the Hierarchy tab`,
            },
      ]
    }),
  )
}
