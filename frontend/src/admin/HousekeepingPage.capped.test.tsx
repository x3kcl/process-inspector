// @vitest-environment jsdom
// #993: a capped preview stopped counting, so every count per engine is a lower bound. Neither the
// page nor the dialog may say that production has no match then: it was perhaps never read.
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

const PROD_NOTE =
  'Counting stopped at the limit, so an engine can have more matches than shown. Production can have matches too.'

const engines = (dev: number, prod: number) => [
  { engineId: 'dev', engineName: 'Orders DEV', environment: 'dev', count: dev },
  { engineId: 'prod', engineName: 'Orders PROD', environment: 'prod', count: prod },
]
const CAPPED = {
  count: 5000,
  capped: true,
  prodInScope: true,
  prodMatched: false,
  perEngine: engines(5000, 0),
  sample: [],
}
const EXACT = { ...CAPPED, count: 2, capped: false, perEngine: engines(2, 0) }

const ok = (data: object) => ({ data, error: undefined, response: { status: 200 } })

function previewPage() {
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
}

async function engineLines() {
  const list = await screen.findByRole('list', { name: 'Matches per engine' })
  return within(list)
    .getAllByRole('listitem')
    .map((li) => li.textContent)
}

describe('Housekeeping capped preview (#993)', () => {
  it('shows each count per engine as a lower bound and says that production can have matches', async () => {
    post.mockResolvedValue(ok(CAPPED))
    previewPage()

    expect(await engineLines()).toEqual([
      'Orders DEV (dev): at least 5000',
      'Orders PROD (prod): at least 0',
    ])
    expect(document.body.textContent).toContain(PROD_NOTE)
  })

  it('does not add the production sentence when production is out of scope or already matched', async () => {
    post.mockResolvedValue(
      ok({ ...CAPPED, prodInScope: false, perEngine: engines(5000, 0).slice(0, 1) }),
    )
    previewPage()
    expect(await engineLines()).toEqual(['Orders DEV (dev): at least 5000'])
    expect(document.body.textContent).not.toContain('Production can have matches')
    cleanup()

    post.mockResolvedValue(ok({ ...CAPPED, prodMatched: true, perEngine: engines(4990, 10) }))
    previewPage()
    expect(await engineLines()).toEqual([
      'Orders DEV (dev): at least 4990',
      'Orders PROD (prod): at least 10',
    ])
    expect(document.body.textContent).toContain('At least 5000 matches, including PRODUCTION')
    expect(document.body.textContent).not.toContain('Production can have matches')
  })

  it('keeps exact counts without a lower bound', async () => {
    post.mockResolvedValue(ok(EXACT))
    previewPage()
    expect(await engineLines()).toEqual(['Orders DEV (dev): 2', 'Orders PROD (prod): 0'])
    expect(document.body.textContent).not.toContain('Counting stopped')
  })

  it('a refresh in the dialog that ends over the cap does not say that production has no match', async () => {
    let previews = 0
    post.mockImplementation((path: string) => {
      if (path === '/api/bulk/history/preview') {
        previews += 1
        return Promise.resolve(ok(previews === 1 ? EXACT : CAPPED))
      }
      return Promise.resolve({
        data: undefined,
        error: { status: 409, code: 'bulk-count-drift', detail: 'The count changed.' },
        response: { status: 409 },
      })
    })
    previewPage()
    await engineLines()
    fireEvent.click(screen.getByRole('button', { name: /^Delete history/ }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(/Reason/), {
      target: { value: 'retention run OPS-42' },
    })
    fireEvent.change(within(dialog).getByLabelText(/Type 2/), { target: { value: '2' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /^Delete 2 / }))
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Refresh the count' }))
    await waitFor(() => {
      expect(dialog.textContent).toContain('5000')
    })

    expect(dialog.textContent).not.toContain('no match now')
    expect(dialog.textContent).not.toContain('Orders DEV (5000)')
    expect(dialog.textContent).toContain('at least 5000 finished instances')
    expect(dialog.textContent).toContain(PROD_NOTE)
    expect(
      within(dialog)
        .getByRole('button', { name: /^Delete 5000 / })
        .hasAttribute('disabled'),
    ).toBe(true)
  })
})
