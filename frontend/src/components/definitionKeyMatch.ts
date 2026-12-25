/** One definition key a typed fragment may mean, with the definition's display name. */
export interface DefinitionKeyOption {
  key: string
  name?: string
}

/** The most options a pick list shows; the rest is named as "first N of M". */
export const MAX_DEFINITION_OPTIONS = 5

/**
 * The process-definition keys a typed value may mean (#871). The engine filter is exact, so an
 * exact key is returned alone; otherwise every definition whose key or name contains the value,
 * ignoring case, in catalog order and once per key. Case definitions do not count.
 */
export function matchDefinitionKeys(
  input: string,
  definitions: readonly { key?: string; name?: string; kind?: string }[],
): DefinitionKeyOption[] {
  const typed = input.trim()
  if (typed === '') return []
  const byKey = new Map<string, DefinitionKeyOption>()
  for (const { key, name, kind } of definitions) {
    if (key === undefined || kind === 'CMMN' || byKey.has(key)) continue
    byKey.set(key, name === undefined ? { key } : { key, name })
  }
  const exact = byKey.get(typed)
  if (exact !== undefined) return [exact]
  const needle = typed.toLowerCase()
  return [...byKey.values()].filter(
    (o) => o.key.toLowerCase().includes(needle) || (o.name ?? '').toLowerCase().includes(needle),
  )
}
