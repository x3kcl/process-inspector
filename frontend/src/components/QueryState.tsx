// One rendering of the whole-request states of a list query (P-30b, #866).
//
//   <QueryState query={query} loading="Loading deployments…">
//     {(data) => <DataTable … rows={data.deployments} />}
//   </QueryState>
//
// - pending: <p role="status"> with the loading text; children are not called.
// - error: <div role="alert" class="error-banner"> with error.message, or errorText(error)
//   when given (e.g. a page's own wording for 403), and a Retry button that calls refetch.
//   Stale data from an earlier success is still rendered below the alert.
// - data: children(data); when isEmpty(data) is true, the empty node instead. A page whose
//   DataTable already shows an empty row leaves isEmpty out.
// - query: a useQuery result, or any object of the same five fields.
// Per-engine partial failures are not handled here; they stay with the page.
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

export function QueryState<T>({
  query,
  loading,
  errorText,
  isEmpty,
  empty,
  children,
}: QueryStateProps<T>) {
  const { data, error } = query
  return (
    <>
      {query.isPending && (
        <p role="status" className="muted">
          {loading}
        </p>
      )}
      {query.isError && error !== null && (
        <div role="alert" className="error-banner">
          {errorText ? errorText(error) : error.message}{' '}
          <button
            type="button"
            onClick={() => {
              void query.refetch()
            }}
          >
            Retry
          </button>
        </div>
      )}
      {data !== undefined &&
        (isEmpty?.(data) === true ? <p className="muted">{empty}</p> : children(data))}
    </>
  )
}
