// @vitest-environment jsdom
// #991: while the engines are still being asked with new filters, the list says so. It states no
// result, count or engine note of the earlier filters.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { CaseInstancesPage } from './CaseInstancesPage'

const get = vi.fn<() => Promise<unknown>>()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: {
      GET: (path: string) =>
        path === '/api/engines'
          ? Promise.resolve({ data: [], error: undefined, response: { status: 200 } })
          : get(),
    },
  }
})

function answer(rows: unknown[]) {
  return {
    data: {
      rows,
      engines: [
        { engineId: 'engine-a', outcome: 'READ', read: rows.length, total: rows.length },
        { engineId: 'e-down', outcome: 'FAILED', read: 0, total: 0, error: 'timed out' },
      ],
    },
    error: undefined,
    response: { status: 200 },
  }
}

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/cases/instances?key=wrong']}>
        <CaseInstancesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function applyKey(key: string) {
  fireEvent.change(screen.getByLabelText('Case definition key'), { target: { value: key } })
  fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }))
}

/** What the page says about the result, in one value. */
function shown() {
  return {
    loading: screen.queryByText('Loading cases…') !== null,
    nothingFound: screen.queryByText(/^No running cases/)?.textContent,
    rows: screen.queryAllByRole('link', { name: 'case-1' }).length,
    count: screen.queryByText(/^Showing/)?.textContent,
    note: screen.queryByText(/^e-down:/)?.textContent,
  }
}

const ONLY_LOADING = {
  loading: true,
  nothingFound: undefined,
  rows: 0,
  count: undefined,
  note: undefined,
}

afterEach(() => {
  cleanup()
  get.mockReset()
})

it('does not say that no case matches the new key before the engines answered', async () => {
  get.mockResolvedValueOnce(answer([]))
  get.mockReturnValue(new Promise(() => undefined))
  open()
  await screen.findByText('No running cases with case definition key wrong on engine-a.')

  applyKey('claim')

  expect(get).toHaveBeenCalledTimes(2)
  expect(shown()).toEqual(ONLY_LOADING)
})

it('does not show the rows, count and engine notes of the earlier key under the new one', async () => {
  get.mockResolvedValueOnce(answer([{ engineId: 'engine-a', caseInstanceId: 'case-1' }]))
  get.mockReturnValue(new Promise(() => undefined))
  open()
  await screen.findByRole('link', { name: 'case-1' })

  applyKey('claim')

  expect(get).toHaveBeenCalledTimes(2)
  expect(shown()).toEqual(ONLY_LOADING)
})
