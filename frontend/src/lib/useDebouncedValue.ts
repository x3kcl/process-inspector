// Stub for the RED commit of #867; the GREEN commit holds the hook.
export function useDebouncedValue<T>(value: T, ms = 400): T {
  return ms < 0 ? value : value
}
