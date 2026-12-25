// @vitest-environment jsdom
// #933 (P-41a): a visible Help button in the topbar opens the shortcut list, which also links the
// tutorials. The dialog is a real focus trap (Tab cycles over Close and the links instead of
// being forced onto Close), Escape closes it and focus goes back to the Help button.
import { readdirSync } from 'node:fs'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Shell } from './Shell'

const BASE = 'https://github.com/x3kcl/process-inspector/blob/main/docs/tutorials/'
const HREFS = readdirSync('../docs/tutorials', { recursive: true })
  .filter((name) => name.endsWith('.md'))
  .sort()
  .map((file) => BASE + file)

const NO_ROLE = {
  username: 'pat',
  role: null,
  engineRoles: {},
  registryAdmin: false,
  accessAdmin: false,
  breakGlass: false,
}
const VIEWER = { ...NO_ROLE, role: 'VIEWER', engineRoles: { eng1: 'VIEWER' } }

let me: unknown = VIEWER
const get = vi.fn((path: string) =>
  Promise.resolve(
    path === '/api/me'
      ? { data: me, response: { status: 200 } }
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
  await screen.findByRole('navigation', { name: 'Main' })
  await screen.findByText('pat')
}

const topbar = () => document.querySelector('header.topbar') as HTMLElement
const help = () => within(topbar()).getByRole('button', { name: 'Help' })
const dialog = () => screen.getByRole('dialog', { name: 'Keyboard shortcuts' })
const links = () => within(dialog()).getAllByRole('link')

describe('Help entry in the topbar (#933)', () => {
  it('the Help button opens the shortcut list', async () => {
    me = VIEWER
    await renderAt('/jobs')
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(help())

    expect(within(dialog()).getByText('Focus the omnibox and select its text')).toBeTruthy()
  })

  it('a user without any role gets the Help button too', async () => {
    me = NO_ROLE
    await renderAt('/')

    fireEvent.click(help())

    expect(links()).toHaveLength(HREFS.length)
  })

  it('the dialog links every tutorial in a new tab', async () => {
    me = VIEWER
    await renderAt('/jobs')
    fireEvent.click(help())

    expect(HREFS).toHaveLength(8)
    expect(links().map((a) => a.getAttribute('href'))).toEqual(HREFS)
    expect(links().map((a) => a.getAttribute('target'))).toEqual(HREFS.map(() => '_blank'))
    expect(
      links().every((a) => (a.getAttribute('rel') ?? '').split(' ').includes('noopener')),
    ).toBe(true)
    expect(within(dialog()).getByRole('heading', { name: 'Tutorials' })).toBeTruthy()
  })

  it('Tab cycles inside the dialog instead of being forced onto Close', async () => {
    me = VIEWER
    await renderAt('/jobs')
    fireEvent.click(help())
    const close = within(dialog()).getByRole('button', { name: 'Close' })
    const first = links()[0]
    expect(document.activeElement).toBe(close)

    // Close is the last stop: Tab wraps to the first link.
    fireEvent.keyDown(close, { key: 'Tab' })
    expect(document.activeElement).toBe(first)

    // On a stop in the middle the browser moves focus: the dialog leaves the key alone.
    const notPrevented = fireEvent.keyDown(first, { key: 'Tab' })
    expect(notPrevented).toBe(true)
    expect(document.activeElement).toBe(first)

    // Shift+Tab on the first stop wraps back to Close.
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(close)
  })

  it('Escape closes the dialog and focus returns to the Help button', async () => {
    me = VIEWER
    await renderAt('/jobs')
    help().focus()
    fireEvent.click(help())

    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' })

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(help())
  })

  it('the Close button closes it too, and the ? key still opens it', async () => {
    me = VIEWER
    await renderAt('/jobs')
    fireEvent.click(help())
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.keyDown(document.body, { key: '?' })

    expect(links()).toHaveLength(HREFS.length)
  })
})
