// @vitest-environment jsdom
// #993: the preview and the dialog name the engines that lose data and say PRODUCTION only when a
// production case matches; the typed count stays required for every production scope; the page
// lists the first matches and says how the business key is compared.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HousekeepingPage } from './HousekeepingPage'
import { OpsDrawerProvider } from '../ops/drawerState'

const post = vi.fn()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: {
      POST: (...args: unknown[]) => post(...args) as unknown,
      GET: () => Promise.resolve({ data: undefined, error: {}, response: { status: 503 } }),
    },
  }
})
vi.mock('../components/toast', () => ({ useToast: () => () => undefined }))
vi.mock('../api/me', async () => {
  const actual = await vi.importActual<typeof import('../api/me')>('../api/me')
  return { ...actual, useMe: () => ({ data: { username: 'admin', role: 'ADMIN' } }) }
})

afterEach(() => {
  cleanup()
  post.mockReset()
})

const DEV_ONLY = {
  count: 21,
  capped: false,
  prodInScope: true,
  prodMatched: false,
  perEngine: [
    { engineId: 'dev', engineName: 'Orders DEV', environment: 'dev', count: 21 },
    { engineId: 'prod', engineName: 'Orders PROD', environment: 'prod', count: 0 },
  ],
  sample: [
    { engineId: 'dev', instanceId: 'p-1', businessKey: 'old-1' },
    { engineId: 'dev', instanceId: 'p-2' },
  ],
}
const BOTH = {
  ...DEV_ONLY,
  count: 3,
  prodMatched: true,
  perEngine: [
    { engineId: 'dev', engineName: 'Orders DEV', environment: 'dev', count: 2 },
    { engineId: 'prod', engineName: 'Orders PROD', environment: 'prod', count: 1 },
  ],
}

async function previewOf(page: object) {
  post.mockImplementation((path: string) =>
    Promise.resolve({
      data: path === '/api/bulk/history/preview' ? page : { id: 'job-1', state: 'PENDING' },
      error: undefined,
      response: { status: 200 },
    }),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <OpsDrawerProvider>
          <HousekeepingPage />
        </OpsDrawerProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  )
  fireEvent.change(screen.getByLabelText(/Definition key/), { target: { value: 'order' } })
  fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
  await waitFor(() => {
    expect(document.body.textContent).toContain(
      `${String((page as { count: number }).count)} match`,
    )
  })
}

async function openDialog() {
  fireEvent.click(screen.getByRole('button', { name: /^Delete history/ }))
  return screen.findByRole('dialog')
}

describe('Housekeeping preview scope (#993)', () => {
  it('counts per engine with its environment, zero included', async () => {
    await previewOf(DEV_ONLY)
    const engines = screen.getByRole('list', { name: 'Matches per engine' })
    expect(
      within(engines)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Orders DEV (dev): 21', 'Orders PROD (prod): 0'])
  })

  it('names only the engine that loses data, and does not say PRODUCTION without a match there', async () => {
    await previewOf(DEV_ONLY)
    expect(document.body.textContent).not.toContain('PRODUCTION')

    const dialog = await openDialog()
    expect(dialog.textContent).toContain('21 finished instances is deleted on Orders DEV (21)')
    expect(dialog.textContent).not.toContain('PRODUCTION')
    expect(within(dialog).queryByText('PROD')).toBeNull()
  })

  it('still asks for the typed count then, and says why', async () => {
    await previewOf(DEV_ONLY)
    const dialog = await openDialog()

    expect(dialog.textContent).toContain(
      'Orders PROD is in scope and has no match now. The scope is resolved again at submit, so the count is asked for.',
    )
    const confirm = within(dialog).getByRole('button', { name: /^Delete 21 / })
    fireEvent.change(within(dialog).getByLabelText(/Reason/), {
      target: { value: 'retention run OPS-42' },
    })
    expect(confirm.hasAttribute('disabled')).toBe(true)
    fireEvent.change(within(dialog).getByLabelText(/Type 21/), { target: { value: '21' } })
    fireEvent.click(confirm)
    await waitFor(() => {
      expect(post).toHaveBeenCalledWith(
        '/api/bulk/history',
        expect.objectContaining({
          body: expect.objectContaining({ confirmedCount: 21 }) as unknown,
        }),
      )
    })
  })

  it('says PRODUCTION and names both engines when a production case matches', async () => {
    await previewOf(BOTH)
    expect(document.body.textContent).toContain('3 matches, including PRODUCTION')

    const dialog = await openDialog()
    expect(dialog.textContent).toContain(
      '3 finished instances is deleted on Orders DEV (2) and Orders PROD (1) — including PRODUCTION',
    )
    expect(within(dialog).getByText('PROD')).not.toBeNull()
    expect(dialog.textContent).not.toContain('has no match now')
  })

  it('lists the first matches with business key, id and engine', async () => {
    await previewOf(DEV_ONLY)
    const table = screen.getByRole('table', { name: 'First 2 of 21 matches' })
    const rows = within(table).getAllByRole('row').slice(1)
    expect(
      rows.map((row) =>
        within(row)
          .getAllByRole('cell')
          .map((c) => c.textContent),
      ),
    ).toEqual([
      ['old-1', 'p-1', 'Orders DEV'],
      ['(none)', 'p-2', 'Orders DEV'],
    ])
  })

  it('a capped count of zero asks to narrow instead of saying that nothing matches', async () => {
    await previewOf({ ...DEV_ONLY, count: 0, capped: true, sample: [] })
    expect(screen.queryByText(/Nothing matches/)).toBeNull()
    expect(screen.getByText(/Too many matches for one run/)).not.toBeNull()
  })

  it('says that the key is compared in full, and sends "starts with" only when chosen', async () => {
    await previewOf(DEV_ONLY)
    expect(screen.getByLabelText(/Business key/).getAttribute('aria-describedby')).toBe(
      'key-match-help',
    )
    expect(document.getElementById('key-match-help')?.textContent).toContain(
      'compared in full, upper and lower case included',
    )

    fireEvent.change(screen.getByLabelText(/Business key/), { target: { value: 'old-' } })
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    await waitFor(() => {
      expect(post).toHaveBeenCalledTimes(2)
    })
    const bodies = () => post.mock.calls.map((call) => (call[1] as { body: object }).body)
    expect(bodies()[1]).toMatchObject({ businessKey: 'old-' })
    expect(bodies()[1]).toHaveProperty('businessKeyPrefix', undefined)

    fireEvent.change(screen.getByLabelText('Key match'), { target: { value: 'prefix' } })
    expect(screen.queryByRole('table')).toBeNull() // the old preview answered another filter
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    await waitFor(() => {
      expect(bodies()[2]).toMatchObject({ businessKey: 'old-', businessKeyPrefix: true })
    })
  })
})
