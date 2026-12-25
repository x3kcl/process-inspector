// @vitest-environment jsdom
// #935 (P-44a): the shell sets document.title from the route and keeps it in step with
// client-side navigation.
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
  document.title = ''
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

describe('Shell page title (#935)', () => {
  it('sets the title of the route it opens on', async () => {
    await renderAt('/jobs')

    expect(document.title).toBe('Jobs — Process Inspector')
  })

  it('follows client-side navigation', async () => {
    await renderAt('/jobs')

    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', {
        name: 'Ops log',
      }),
    )

    expect(document.title).toBe('Ops log — Process Inspector')
  })

  it('a deep-linked instance page names the instance and the engine', async () => {
    await renderAt('/inspect/eng1/inst-1')

    expect(document.title).toBe('inst-1 · eng1 — Process Inspector')
  })
})
