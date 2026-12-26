// @vitest-environment jsdom
// #982: saved and team views of the Jobs page. They live in the same stores as the search views
// and carry page "jobs"; each page lists its own views only, and a view links back to its page.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SavedViewsSection } from '../views/SavedViewsSection'
import { JobsPage } from './JobsPage'

const send = vi.fn<(method: string, path: string, init: unknown) => Promise<unknown>>()
const SAVED = [
  { id: 1, name: 'Failed orders', page: 'search', search: 'status=FAILED' },
  { id: 2, name: 'Dead on A', page: 'jobs', search: 'engine=engine-a&lane=deadletter' },
]
const TEAM = [
  { id: 3, name: 'Team failures', page: 'search', search: 'status=FAILED', author: 'olga' },
  { id: 4, name: 'Team timers', page: 'jobs', search: 'lane=timer', author: 'olga' },
]
const GETS: Record<string, unknown> = {
  '/api/jobs': { rows: [], cappedEngines: [] },
  '/api/engines': [{ id: 'engine-a' }],
  '/api/me': { username: 'olga', role: 'OPERATOR' },
  '/api/views': SAVED,
  '/api/team-views': TEAM,
  '/api/recents': [],
}
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: {
      GET: (path: string) =>
        Promise.resolve({ data: GETS[path] ?? {}, error: undefined, response: { status: 200 } }),
      PUT: (path: string, init: unknown) => send('PUT', path, init),
      POST: (path: string, init: unknown) => send('POST', path, init),
      DELETE: (path: string, init: unknown) => send('DELETE', path, init),
    },
  }
})

beforeEach(() => {
  vi.useFakeTimers()
  send.mockResolvedValue({ data: {}, error: undefined, response: { ok: true, status: 200 } })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  send.mockReset()
})

const settle = () => act(() => vi.advanceTimersByTimeAsync(50))

async function open(page: React.ReactElement, url: string) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[url]}>{page}</MemoryRouter>
    </QueryClientProvider>,
  )
  await settle()
}

const hrefs = () => screen.getAllByRole('link').map((link) => link.getAttribute('href'))

describe('views of the Jobs page (#982)', () => {
  it('lists the jobs views only, each linking back to the Jobs page', async () => {
    await open(<JobsPage />, '/jobs')

    expect(hrefs()).toEqual(
      expect.arrayContaining(['/jobs?engine=engine-a&lane=deadletter', '/jobs?lane=timer']),
    )
    expect(document.body.textContent).not.toContain('Failed orders')
    expect(document.body.textContent).not.toContain('Team failures')
  })

  it('leaves the jobs views out of the start page', async () => {
    await open(<SavedViewsSection />, '/')

    expect(document.body.textContent).toContain('Failed orders')
    expect(document.body.textContent).toContain('Team failures')
    expect(document.body.textContent).not.toContain('Dead on A')
    expect(document.body.textContent).not.toContain('Team timers')
  })

  it('saves the filters of the address as a jobs view', async () => {
    await open(<JobsPage />, '/jobs?lane=deadletter&element=charge&sort=due:asc')

    const save = screen.queryByRole('button', { name: 'Save current view…' })
    expect(save).not.toBeNull()
    fireEvent.click(save as HTMLElement)
    fireEvent.change(screen.getByLabelText('view name'), { target: { value: 'Charges' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await settle()

    expect(send).toHaveBeenCalledWith('PUT', '/api/views', {
      body: {
        name: 'Charges',
        page: 'jobs',
        search: 'element=charge&lane=deadletter&sort=due%3Aasc',
      },
    })
  })

  it('offers nothing to save on the unfiltered page', async () => {
    await open(<JobsPage />, '/jobs')

    expect(screen.queryByRole('button', { name: 'Save current view…' })).toBeNull()
    expect(document.body.textContent).toContain('Dead on A')
  })

  it('publishes a jobs view to the team as a jobs view', async () => {
    await open(<JobsPage />, '/jobs')

    const publish = screen.queryByRole('button', { name: 'Publish to team…' })
    expect(publish).not.toBeNull()
    fireEvent.click(publish as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }))
    await settle()

    expect(send).toHaveBeenCalledWith('POST', '/api/team-views', {
      body: expect.objectContaining({
        name: 'Dead on A',
        page: 'jobs',
        search: 'engine=engine-a&lane=deadletter',
      }) as unknown,
    })
  })

  it('deletes a jobs view', async () => {
    await open(<JobsPage />, '/jobs')

    const remove = screen.queryByRole('button', { name: 'delete view Dead on A' })
    expect(remove).not.toBeNull()
    fireEvent.click(remove as HTMLElement)
    await settle()

    expect(send).toHaveBeenCalledWith('DELETE', '/api/views/{id}', { params: { path: { id: 2 } } })
  })
})
