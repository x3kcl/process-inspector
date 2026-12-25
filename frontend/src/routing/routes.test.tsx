// @vitest-environment jsdom
// P-17 (#856): an unknown URL and a render error in the index route both fell through to
// react-router's default "Unexpected Application Error!" screen — no topbar, no way back.
// The route tree must answer an unknown path with a Not Found page INSIDE the shell, and
// give the root and index routes the app's own error panel.
import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router'
import type { RouteObject } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appRoutes } from './routes'

function FakeShell() {
  return (
    <div>
      <span>FAKE SHELL</span>
      <Outlet />
    </div>
  )
}

function Throws(): ReactNode {
  throw new Error('render exploded')
}

const pages: RouteObject[] = [
  { path: 'search', element: <p>SEARCH PAGE</p> },
  { path: 'boom', element: <Throws />, errorElement: <p>OWN BOUNDARY</p> },
]

function renderAt(path: string, parts: { shell?: ReactNode; home?: ReactNode } = {}) {
  const router = createMemoryRouter(
    appRoutes({ shell: parts.shell ?? <FakeShell />, home: parts.home ?? <p>HOME PAGE</p>, pages }),
    { initialEntries: [path] },
  )
  render(<RouterProvider router={router} />)
}

beforeEach(() => {
  // React and react-router log every caught render error; keep the test output readable.
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('appRoutes: unknown URL (#856)', () => {
  it('renders "Page not found" inside the shell, with links home and to search', () => {
    renderAt('/nope-nothing')

    expect(screen.getByRole('heading', { name: 'Page not found' })).not.toBeNull()
    expect(screen.getByText('FAKE SHELL')).not.toBeNull()
    expect(screen.getByRole('link', { name: /home/i }).getAttribute('href')).toBe('/')
    expect(screen.getByRole('link', { name: /search/i }).getAttribute('href')).toBe('/search')
    expect(screen.queryByText(/Unexpected Application Error/)).toBeNull()
  })

  it('catches a nested unknown path too', () => {
    renderAt('/admin/nope/deeper')

    expect(screen.getByRole('heading', { name: 'Page not found' })).not.toBeNull()
    expect(screen.getByText('FAKE SHELL')).not.toBeNull()
  })

  it('leaves known routes alone', () => {
    renderAt('/search')
    expect(screen.getByText('SEARCH PAGE')).not.toBeNull()
    expect(screen.queryByRole('heading', { name: 'Page not found' })).toBeNull()
    cleanup()

    renderAt('/')
    expect(screen.getByText('HOME PAGE')).not.toBeNull()
    expect(screen.queryByRole('heading', { name: 'Page not found' })).toBeNull()
  })
})

describe('appRoutes: render errors (#856)', () => {
  it('shows the app error panel inside the shell when the index route throws', () => {
    renderAt('/', { home: <Throws /> })

    const panel = screen.getByRole('alert')
    expect(panel.textContent).toContain('render exploded')
    expect(screen.getByRole('button', { name: 'Reload' })).not.toBeNull()
    expect(screen.getByText('FAKE SHELL')).not.toBeNull()
    expect(screen.queryByText(/Unexpected Application Error/)).toBeNull()
  })

  it('shows the app error panel when the shell itself throws', () => {
    renderAt('/', { shell: <Throws /> })

    expect(screen.getByRole('alert').textContent).toContain('render exploded')
    expect(screen.getByRole('button', { name: 'Reload' })).not.toBeNull()
    expect(screen.queryByText(/Unexpected Application Error/)).toBeNull()
  })

  it("keeps a page's own errorElement", () => {
    renderAt('/boom')

    expect(screen.getByText('OWN BOUNDARY')).not.toBeNull()
    expect(screen.getByText('FAKE SHELL')).not.toBeNull()
  })
})
