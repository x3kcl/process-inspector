// @vitest-environment jsdom
// P-30c (#867): list-page filters live in the URL query (replace, not push) and reach the
// query key only after a 400 ms pause.
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useDebouncedValue } from './useDebouncedValue'
import { useUrlFilters } from './useUrlFilters'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

type Filters = Record<'name' | 'lane', string>
let filters: Filters
let setFilters: (patch: Partial<Filters>) => void

function Probe() {
  ;[filters, setFilters] = useUrlFilters({ name: '', lane: 'dlq' })
  return null
}

/** Mounts the probe at `url`, with one earlier history entry (/start) below it. */
function mount(url: string) {
  const router = createMemoryRouter(
    [
      { path: '/start', element: null },
      { path: '/x', element: <Probe /> },
    ],
    { initialEntries: ['/start', url] },
  )
  const view = render(<RouterProvider router={router} />)
  return { router, view }
}

describe('useUrlFilters', () => {
  it('reads known keys from the URL and falls back to the defaults', () => {
    mount('/x?name=a&other=1')
    expect(filters).toEqual({ name: 'a', lane: 'dlq' })
  })

  it('writes a patch into the URL and keeps the params it does not own', () => {
    const { router } = mount('/x?name=a&other=1')
    act(() => {
      setFilters({ name: 'b' })
    })
    const params = new URLSearchParams(router.state.location.search)
    expect(params.get('name')).toBe('b')
    expect(params.get('other')).toBe('1')
    expect(params.has('lane')).toBe(false)
    expect(filters).toEqual({ name: 'b', lane: 'dlq' })
  })

  it('deletes the param when the value is empty or the default', () => {
    const { router } = mount('/x?name=a&lane=timer&other=1')
    expect(filters).toEqual({ name: 'a', lane: 'timer' })
    act(() => {
      setFilters({ name: '' })
    })
    expect(router.state.location.search).toBe('?lane=timer&other=1')
    act(() => {
      setFilters({ lane: 'dlq' })
    })
    expect(router.state.location.search).toBe('?other=1')
    expect(filters).toEqual({ name: '', lane: 'dlq' })
  })

  it('never writes or removes a key outside the defaults', () => {
    const { router } = mount('/x?other=1')
    act(() => {
      setFilters({ name: 'b', other: 'x', extra: 'y' } as Partial<Filters>)
    })
    expect(router.state.location.search).toBe('?other=1&name=b')
    expect(filters).toEqual({ name: 'b', lane: 'dlq' })
  })

  it('replaces the history entry instead of pushing one', async () => {
    const { router } = mount('/x?name=a')
    act(() => {
      setFilters({ name: 'b' })
    })
    expect(router.state.historyAction).toBe('REPLACE')
    await act(() => router.navigate(-1))
    expect(router.state.location.pathname).toBe('/start')
  })

  it('returns the same values after a remount at the same URL', () => {
    const first = mount('/x?name=a')
    act(() => {
      setFilters({ name: 'kept', lane: 'timer' })
    })
    const url = first.router.state.location.pathname + first.router.state.location.search
    first.view.unmount()
    mount(url)
    expect(filters).toEqual({ name: 'kept', lane: 'timer' })
  })

  it('keeps one setter across URL changes and does not navigate for an unchanged value', () => {
    const { router } = mount('/x?name=a')
    const before = setFilters
    act(() => {
      setFilters({ name: 'b' })
    })
    expect(router.state.location.search).toBe('?name=b')
    expect(setFilters).toBe(before)
    const navigations = vi.fn()
    router.subscribe(navigations)
    act(() => {
      setFilters({ name: 'b', lane: 'dlq' })
    })
    expect(navigations).not.toHaveBeenCalled()
  })
})

describe('useDebouncedValue', () => {
  it('holds the old value until 400 ms have passed without a change', () => {
    vi.useFakeTimers()
    const hook = renderHook(({ value }) => useDebouncedValue(value), {
      initialProps: { value: 'a' },
    })
    expect(hook.result.current).toBe('a')
    hook.rerender({ value: 'ab' })
    act(() => {
      vi.advanceTimersByTime(399)
    })
    expect(hook.result.current).toBe('a')
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(hook.result.current).toBe('ab')
  })

  it('restarts the wait when the value changes again', () => {
    vi.useFakeTimers()
    const hook = renderHook(({ value }) => useDebouncedValue(value), {
      initialProps: { value: 'a' },
    })
    hook.rerender({ value: 'ab' })
    act(() => {
      vi.advanceTimersByTime(300)
    })
    hook.rerender({ value: 'abc' })
    act(() => {
      vi.advanceTimersByTime(399)
    })
    expect(hook.result.current).toBe('a')
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(hook.result.current).toBe('abc')
  })

  it('takes the wait as its second argument', () => {
    vi.useFakeTimers()
    const hook = renderHook(({ value }) => useDebouncedValue(value, 50), {
      initialProps: { value: 1 },
    })
    hook.rerender({ value: 2 })
    act(() => {
      vi.advanceTimersByTime(49)
    })
    expect(hook.result.current).toBe(1)
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(hook.result.current).toBe(2)
  })

  it('clears its timer on unmount', () => {
    vi.useFakeTimers()
    const hook = renderHook(({ value }) => useDebouncedValue(value), {
      initialProps: { value: 'a' },
    })
    hook.rerender({ value: 'ab' })
    expect(vi.getTimerCount()).toBe(1)
    hook.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
