// List-page filters in the URL query (P-30c, #867), so a reload or a shared link shows the
// same list. Not the search page's codec: that stays search/urlState.ts.
//
//   const [filters, setFilters] = useUrlFilters({ name: '', sort: '' })
//   setFilters({ name: 'order' })   // ?name=order, by history replace (no new entry)
//
// - The keys of `defaults` are the params this hook owns; other params in the URL are kept
//   and never written. `defaults` is read once, on the first render.
// - A value that is '' or equal to its default is removed from the URL.
// - Values are strings; a page parses numbers and dates itself.
// - setFilters is the same function on every render and does not navigate when nothing
//   changes, so it is safe in an effect. Two calls before the next render do not add up:
//   put all keys of one change into one patch.
// House pattern for a text filter: local draft state -> useDebouncedValue(draft) ->
// setFilters in an effect; form submit calls setFilters at once; the queryKey reads
// `filters`, never the draft. The draft is seeded from `filters` once, so the page also
// resets it when `filters` changes to a value it did not write itself (a link to the same
// page): see the `seen` state in catalog/DeploymentsPage.tsx.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'

export function useUrlFilters<K extends string>(
  defaults: Record<K, string>,
): [Record<K, string>, (patch: Partial<Record<K, string>>) => void] {
  const [stable] = useState(defaults)
  const [params, setParams] = useSearchParams()
  const latest = useRef({ params, setParams })
  useEffect(() => {
    latest.current = { params, setParams }
  })
  const filters = useMemo(() => {
    const read = { ...stable }
    for (const key of Object.keys(stable) as K[]) read[key] = params.get(key) ?? stable[key]
    return read
  }, [params, stable])
  const setFilters = useCallback(
    (patch: Partial<Record<K, string>>) => {
      const current = latest.current
      const next = new URLSearchParams(current.params)
      for (const key of Object.keys(stable) as K[]) {
        const value = patch[key]
        if (value === undefined) continue
        if (value === '' || value === stable[key]) next.delete(key)
        else next.set(key, value)
      }
      if (next.toString() !== current.params.toString()) current.setParams(next, { replace: true })
    },
    [stable],
  )
  return [filters, setFilters]
}
