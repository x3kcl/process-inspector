// Stub for the RED commit of #866; the GREEN commit holds the component.
import type { ReactNode } from 'react'

export interface QueryLike<T> {
  isPending: boolean
  isError: boolean
  error: Error | null
  data: T | undefined
  refetch: () => unknown
}

export interface QueryStateProps<T> {
  query: QueryLike<T>
  loading: string
  errorText?: (error: Error) => string
  isEmpty?: (data: T) => boolean
  empty?: ReactNode
  children: (data: T) => ReactNode
}

export function QueryState<T>({ query }: QueryStateProps<T>): ReactNode {
  return query.isPending ? null : null
}
