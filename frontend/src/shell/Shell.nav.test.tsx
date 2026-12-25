// @vitest-environment jsdom
// #870 (P-39): the top-bar links live in ONE <nav aria-label="Main">, grouped Operate / Browse /
// Admin. The link of the current page carries aria-current="page" (also on a sub-route). An entry
// the user may not open is not a link: it is aria-disabled and says why as visible text
// ("needs ADMIN"), not only in a hover title. An admin-only user (#771) sees only the admin
// entries they hold a grant for.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Shell } from './Shell'

const NO_ROLE = {
  username: 'pat',
  role: null,
  engineRoles: {},
  registryAdmin: false,
  accessAdmin: false,
  breakGlass: false,
}
const VIEWER = { ...NO_ROLE, role: 'VIEWER', engineRoles: { eng1: 'VIEWER' } }
const ADMIN = { ...NO_ROLE, role: 'ADMIN', engineRoles: { eng1: 'ADMIN' } }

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

/** Renders the shell at `path` and waits until GET /api/me has answered (the routed page shows). */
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
const groupNames = () =>
  within(nav())
    .getAllByRole('group')
    .map((g) => g.getAttribute('aria-label'))
/** The visible text of every entry of one group, in order. */
const entries = (group: string) =>
  within(within(nav()).getByRole('group', { name: group }))
    .getAllByRole('listitem')
    .map((li) => li.textContent)
const currentLinks = () =>
  within(nav())
    .getAllByRole('link')
    .filter((a) => a.hasAttribute('aria-current'))
    .map((a) => `${a.textContent}=${a.getAttribute('aria-current') ?? ''}`)

describe('Shell main navigation (#870)', () => {
  it('a VIEWER gets one Main nav with the groups Operate, Browse, Admin in that order', async () => {
    me = VIEWER
    await renderAt('/definitions')

    expect(screen.getAllByRole('navigation', { name: 'Main' })).toHaveLength(1)
    expect(document.querySelector('header.topbar')?.contains(nav())).toBe(true)
    expect(groupNames()).toEqual(['Operate', 'Browse', 'Admin'])
    expect(entries('Operate')).toEqual([
      'Ops log',
      'Find tasks',
      'Task browser',
      'Jobs',
      'Incidents',
    ])
    expect(entries('Browse')).toEqual(['Definitions', 'Deployments', 'Cases'])
    expect(entries('Admin')).toEqual([
      'Housekeeping needs ADMIN',
      'Engines needs REGISTRY_ADMIN',
      'Access needs ACCESS_ADMIN',
      'Demand check needs ADMIN',
    ])
  })

  it('marks only the link of the current page, also on a sub-route', async () => {
    me = VIEWER
    await renderAt('/definitions')
    expect(currentLinks()).toEqual(['Definitions=page'])
    cleanup()

    await renderAt('/definitions/e1/d1')
    expect(currentLinks()).toEqual(['Definitions=page'])
    cleanup()

    // "/tasks" must not light up on "/task-browser" (shared prefix, different page).
    await renderAt('/task-browser')
    expect(currentLinks()).toEqual(['Task browser=page'])
    cleanup()

    await renderAt('/')
    expect(currentLinks()).toEqual([])
  })

  it('an entry the VIEWER may not open is no link and no tab stop, and is marked disabled', async () => {
    me = VIEWER
    await renderAt('/definitions')

    const admin = within(nav()).getByRole('group', { name: 'Admin' })
    expect(within(admin).queryAllByRole('link')).toEqual([])
    const disabled = within(admin)
      .getAllByRole('listitem')
      .map((li) => li.querySelector('[aria-disabled="true"]'))
    expect(disabled.map((el) => el?.textContent)).toEqual([
      'Housekeeping needs ADMIN',
      'Engines needs REGISTRY_ADMIN',
      'Access needs ACCESS_ADMIN',
      'Demand check needs ADMIN',
    ])
    expect(disabled.every((el) => el !== null && !el.hasAttribute('tabindex'))).toBe(true)
    // The reason is on the page, not in a hover title.
    expect(admin.querySelectorAll('[title]')).toHaveLength(0)
  })

  it('an ADMIN gets Housekeeping and Demand check as links without a reason', async () => {
    me = ADMIN
    await renderAt('/admin/housekeeping')

    expect(entries('Admin')).toEqual([
      'Housekeeping',
      'Engines needs REGISTRY_ADMIN',
      'Access needs ACCESS_ADMIN',
      'Demand check',
    ])
    const admin = within(nav()).getByRole('group', { name: 'Admin' })
    expect(
      within(admin)
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toEqual(['/admin/housekeeping', '/admin/remediation-demand'])
    expect(currentLinks()).toEqual(['Housekeeping=page'])
  })

  it('a holder of both fleet grants and an engine role gets Engines and Access as links', async () => {
    me = { ...VIEWER, registryAdmin: true, accessAdmin: true }
    await renderAt('/admin/access')

    expect(entries('Admin')).toEqual([
      'Housekeeping needs ADMIN',
      'Engines',
      'Access',
      'Demand check needs ADMIN',
    ])
    expect(currentLinks()).toEqual(['Access=page'])
  })

  it('an admin-only user (#771) gets only the admin entries they hold a grant for', async () => {
    me = { ...NO_ROLE, accessAdmin: true }
    await renderAt('/admin/access')

    expect(groupNames()).toEqual(['Admin'])
    expect(entries('Admin')).toEqual(['Access'])
    expect(
      within(nav())
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toEqual(['/admin/access'])
  })
})
