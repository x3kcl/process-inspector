// The value, once it has stopped changing for `ms` (P-30c, #867). List pages put the
// debounced filter into the URL / query key, so typing is one request, not one per key.
import { useEffect, useState } from 'react'

export function useDebouncedValue<T>(value: T, ms = 400): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebounced(value)
    }, ms)
    return () => {
      clearTimeout(timer)
    }
  }, [value, ms])
  return debounced
}
