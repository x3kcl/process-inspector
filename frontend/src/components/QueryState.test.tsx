// @vitest-environment jsdom
// P-30b (#866): one rendering of the whole-request states of a list query. Plain
// query-shaped objects stand in for useQuery results, so no QueryClient is needed.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/client'
import { QueryState, type QueryLike } from './QueryState'

afterEach(cleanup)

function query(over: Partial<QueryLike<string[]>>): QueryLike<string[]> {
  return {
    isPending: false,
    isError: false,
    error: null,
    data: undefined,
    refetch: vi.fn(),
    ...over,
  }
}

const list = vi.fn((rows: string[]) => <ul aria-label="rows">{rows.join(',')}</ul>)

afterEach(() => {
  list.mockClear()
})

describe('QueryState', () => {
  it('pending: a status line with the loading text, children not called', () => {
    render(
      <QueryState query={query({ isPending: true })} loading="Loading things…">
        {list}
      </QueryState>,
    )
    expect(screen.getByRole('status').textContent).toBe('Loading things…')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(list).not.toHaveBeenCalled()
  })

  it('error: an error-banner alert with the message and a Retry that refetches once', () => {
    const refetch = vi.fn()
    render(
      <QueryState
        query={query({ isError: true, error: new Error('engine-a timed out'), refetch })}
        loading="Loading things…"
      >
        {list}
      </QueryState>,
    )
    const alert = screen.getByRole('alert')
    expect(alert.className).toContain('error-banner')
    expect(alert.textContent).toContain('engine-a timed out')
    expect(screen.queryByRole('status')).toBeNull()
    expect(list).not.toHaveBeenCalled()
    expect(refetch).not.toHaveBeenCalled()
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('error: errorText replaces the raw message (the 403 wording of a page)', () => {
    const errorText = (error: Error) =>
      error instanceof ApiError && error.status === 403 ? 'ADMIN role required.' : error.message
    render(
      <QueryState
        query={query({ isError: true, error: new ApiError(403, {}) })}
        loading="Loading things…"
        errorText={errorText}
      >
        {list}
      </QueryState>,
    )
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('ADMIN role required.')
    expect(alert.textContent).not.toContain(new ApiError(403, {}).message)
  })

  it('success: renders children(data)', () => {
    render(
      <QueryState query={query({ data: ['a', 'b'] })} loading="Loading things…">
        {list}
      </QueryState>,
    )
    expect(screen.getByRole('list', { name: 'rows' }).textContent).toBe('a,b')
    expect(list).toHaveBeenCalledWith(['a', 'b'])
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('success and isEmpty(data): the empty text, children not called', () => {
    render(
      <QueryState
        query={query({ data: [] })}
        loading="Loading things…"
        isEmpty={(rows) => rows.length === 0}
        empty="No things match."
      >
        {list}
      </QueryState>,
    )
    expect(screen.getByText('No things match.')).toBeTruthy()
    expect(list).not.toHaveBeenCalled()
  })

  it('success, isEmpty given and data not empty: children, no empty text', () => {
    render(
      <QueryState
        query={query({ data: ['a'] })}
        loading="Loading things…"
        isEmpty={(rows) => rows.length === 0}
        empty="No things match."
      >
        {list}
      </QueryState>,
    )
    expect(screen.getByRole('list', { name: 'rows' }).textContent).toBe('a')
    expect(screen.queryByText('No things match.')).toBeNull()
  })

  it('error while stale data exists: the alert and children(data) are both shown', () => {
    render(
      <QueryState
        query={query({ isError: true, error: new Error('refresh failed'), data: ['old'] })}
        loading="Loading things…"
      >
        {list}
      </QueryState>,
    )
    expect(screen.getByRole('alert').textContent).toContain('refresh failed')
    expect(screen.getByRole('list', { name: 'rows' }).textContent).toBe('old')
  })
})
