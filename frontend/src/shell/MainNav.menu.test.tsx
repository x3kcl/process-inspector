// @vitest-environment jsdom
// #932 (P-43a): below 900 px the main nav folds behind a "Menu" button (the CSS does the folding;
// jsdom loads no CSS, so this pins the state the CSS reads). The button says whether the menu is
// open (aria-expanded) and which element it controls; the nav carries data-open while open. Escape
// and a route change close it.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Shell } from './Shell'

const VIEWER = {
  username: 'pat',
  role: 'VIEWER',
  engineRoles: { eng1: 'VIEWER' },
  registryAdmin: false,
  accessAdmin: false,
  breakGlass: false,
}

const get = vi.fn((path: string) =>
  Promise.resolve(
    path === '/api/me'
      ? { data: VIEWER, response: { status: 200 } }
      : { data: [], error: undefined, response: { status: 200 } },
  ),
)
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return { ...actual, api: { GET: (...a: [string]) => get(...a) } }
})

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
afterEach(() => {
  cleanup()
  get.mockClear()
})

async function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<Shell />}>
            <Route path="*" element={<p>routed page</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await screen.findByText('routed page')
}

const nav = () => screen.getByRole('navigation', { name: 'Main' })
const menu = () => within(nav()).getByRole('button', { name: 'Menu' })

describe('Main nav Menu button (#932)', () => {
  it('starts closed and controls the element that wraps the three groups', async () => {
    await renderAt('/jobs')

    expect(menu().getAttribute('aria-expanded')).toBe('false')
    expect(nav().hasAttribute('data-open')).toBe(false)
    const controlled = document.getElementById(menu().getAttribute('aria-controls') ?? '')
    expect(controlled).not.toBeNull()
    expect(nav().contains(controlled)).toBe(true)
    expect(within(controlled as HTMLElement).getAllByRole('group')).toHaveLength(3)
    // The button is not inside what it hides.
    expect(controlled?.contains(menu())).toBe(false)
  })

  it('a click opens it, a second click closes it', async () => {
    await renderAt('/jobs')

    fireEvent.click(menu())
    expect(menu().getAttribute('aria-expanded')).toBe('true')
    expect(nav().hasAttribute('data-open')).toBe(true)

    fireEvent.click(menu())
    expect(menu().getAttribute('aria-expanded')).toBe('false')
    expect(nav().hasAttribute('data-open')).toBe(false)
  })

  it('Escape closes it and puts focus on the button', async () => {
    await renderAt('/jobs')
    fireEvent.click(menu())
    const link = within(nav()).getByRole('link', { name: 'Incidents' })
    link.focus()

    fireEvent.keyDown(link, { key: 'Escape' })

    expect(menu().getAttribute('aria-expanded')).toBe('false')
    expect(nav().hasAttribute('data-open')).toBe(false)
    expect(document.activeElement).toBe(menu())
  })

  it('a route change closes it', async () => {
    await renderAt('/jobs')
    fireEvent.click(menu())
    expect(nav().hasAttribute('data-open')).toBe(true)

    fireEvent.click(within(nav()).getByRole('link', { name: 'Incidents' }))

    expect(
      within(nav()).getByRole('link', { name: 'Incidents' }).getAttribute('aria-current'),
    ).toBe('page')
    expect(menu().getAttribute('aria-expanded')).toBe('false')
    expect(nav().hasAttribute('data-open')).toBe(false)
  })

  it('a greyed entry keeps its reason as text inside the controlled element', async () => {
    await renderAt('/jobs')
    fireEvent.click(menu())

    const controlled = document.getElementById(menu().getAttribute('aria-controls') ?? '')
    expect(within(controlled as HTMLElement).getByText('needs REGISTRY_ADMIN')).toBeTruthy()
  })
})
