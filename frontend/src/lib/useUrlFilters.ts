// Stub for the RED commit of #867; the GREEN commit holds the hook.
export function useUrlFilters<K extends string>(
  defaults: Record<K, string>,
): [Record<K, string>, (patch: Partial<Record<K, string>>) => void] {
  return [
    Object.fromEntries(Object.keys(defaults).map((key) => [key, '?'])) as Record<K, string>,
    () => {},
  ]
}
