// @vitest-environment jsdom
// P-19a (#857): while sign-in is required the shell must be quiet — no routed page, no engine
// strip, no drawer, no omnibox engine reads. Before, all of them ran under the Sign in dialog:
// every call answered 401, red banners sat behind the dialog and Tab walked into the topbar.
// Real useMe and a real routed child (Shell.test.tsx mocks useMe and so cannot see this).
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api } from '../api/client'
import { setSignedOut } from '../api/session'
import { Shell } from './Shell'

let meStatus = 401
let probeStatus = 200
const get = vi.fn((path: string) => {
  const status = path === '/api/me' ? meStatus : path === '/api/probe' ? probeStatus : 200
  if (status !== 200) {
    return Promise.resolve({ data: undefined, error: {}, response: { status } })
  }
  return Promise.resolve({
    data: path === '/api/me' ? { role: 'VIEWER', engineRoles: {}, username: 'viewer' } : [],
    error: undefined,
    response: { status: 200 },
  })
})
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return { ...actual, api: { GET: (...a: [string]) => get(...a) } }
})

/** A routed page with one gated read of its own, like every real page. */
function Probe() {
  useQuery({
    queryKey: ['probe'],
    queryFn: async () => {
      const { data, response } = await (api.GET as unknown as typeof get)('/api/probe')
      if (data === undefined) throw new ApiError(response.status, {})
      return data
    },
    retry: false,
  })
  return <p>ROUTED PAGE</p>
}

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.stubGlobal(
    'EventSource',
    class {
      close() {}
      addEventListener() {}
      removeEventListener() {}
    },
  )
})

const T0 = Date.parse('2026-12-01T10:00:00.000Z')

beforeEach(() => {
  meStatus = 401
  probeStatus = 200
  get.mockClear()
  // Only the clock is faked (query timestamps); timers stay real for waitFor.
  vi.useFakeTimers({ toFake: ['Date'], now: T0 })
})

afterEach(() => {
  cleanup()
  setSignedOut(false)
  vi.useRealTimers()
})

function renderShell(): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Routes>
          <Route element={<Shell />}>
            <Route index element={<Probe />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return client
}

const signInButton = () => screen.queryByRole('button', { name: /sign in/i })
const topbar = () => document.querySelector('header.topbar')
const calledPaths = () => [...new Set(get.mock.calls.map(([path]) => path))]

describe('Shell while sign-in is required (#857)', () => {
  it('signed-out boot: no routed page, only /api/me is called, the topbar is inert', async () => {
    renderShell()
    expect(await screen.findByRole('button', { name: /sign in/i })).not.toBeNull()

    expect(screen.queryByText('ROUTED PAGE')).toBeNull()
    expect(calledPaths()).toEqual(['/api/me'])
    expect(topbar()?.hasAttribute('inert')).toBe(true)
    expect(screen.queryAllByRole('alert')).toEqual([])
    // The dialog itself stays reachable: it is not inside the inert topbar.
    expect(topbar()?.contains(signInButton())).toBe(false)
  })

  it('signing in brings the routed page back and lifts inert', async () => {
    const client = renderShell()
    expect(await screen.findByRole('button', { name: /sign in/i })).not.toBeNull()
    expect(screen.queryByText('ROUTED PAGE')).toBeNull()

    meStatus = 200
    vi.setSystemTime(T0 + 5_000)
    await client.invalidateQueries()

    expect(await screen.findByText('ROUTED PAGE')).not.toBeNull()
    expect(signInButton()).toBeNull()
    expect(topbar()?.hasAttribute('inert')).toBe(false)
    expect(calledPaths()).toContain('/api/probe')
  })

  it('explicit sign-out with a still-valid session: the page is not rendered either', async () => {
    meStatus = 200
    renderShell()
    expect(await screen.findByText('ROUTED PAGE')).not.toBeNull()
    expect(topbar()?.hasAttribute('inert')).toBe(false)

    setSignedOut(true)

    await waitFor(() => {
      expect(signInButton()).not.toBeNull()
    })
    expect(screen.queryByText('ROUTED PAGE')).toBeNull()
    expect(topbar()?.hasAttribute('inert')).toBe(true)

    setSignedOut(false)
    expect(await screen.findByText('ROUTED PAGE')).not.toBeNull()
  })

  it('a 401 in mid-session takes the page away, and signing in again brings it back', async () => {
    meStatus = 200
    const client = renderShell()
    expect(await screen.findByText('ROUTED PAGE')).not.toBeNull()
    expect(signInButton()).toBeNull()

    // The session ends: the page's own read answers 401.
    probeStatus = 401
    await client.invalidateQueries({ queryKey: ['probe'] })
    await waitFor(() => {
      expect(signInButton()).not.toBeNull()
    })
    expect(screen.queryByText('ROUTED PAGE')).toBeNull()
    expect(topbar()?.hasAttribute('inert')).toBe(true)

    // The SignIn form's own sequence after valid credentials: /api/me answered, invalidate all.
    probeStatus = 200
    vi.setSystemTime(T0 + 60_000)
    await client.invalidateQueries()

    expect(await screen.findByText('ROUTED PAGE')).not.toBeNull()
    await waitFor(() => {
      expect(signInButton()).toBeNull()
    })
    expect(topbar()?.hasAttribute('inert')).toBe(false)
  })

  it('a second 401 after signing in again asks for sign-in again', async () => {
    meStatus = 200
    const client = renderShell()
    expect(await screen.findByText('ROUTED PAGE')).not.toBeNull()
    probeStatus = 401
    await client.invalidateQueries({ queryKey: ['probe'] })
    await waitFor(() => {
      expect(signInButton()).not.toBeNull()
    })

    // /api/me accepts the credentials, the page's read still answers 401.
    vi.setSystemTime(T0 + 60_000)
    await client.invalidateQueries()

    await waitFor(() => {
      expect(get.mock.calls.filter(([path]) => path === '/api/probe').length).toBeGreaterThan(2)
    })
    await waitFor(() => {
      expect(signInButton()).not.toBeNull()
    })
    expect(screen.queryByText('ROUTED PAGE')).toBeNull()
  })
})
