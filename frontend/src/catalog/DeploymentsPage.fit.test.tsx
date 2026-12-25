// @vitest-environment jsdom
// P-30d (#868), fix round: the filter field follows the URL when the URL changes from outside
// the page (a link to /deployments while ?name=ord is shown), and the page's own URL writes
// never overwrite what the user is typing.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Link, MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DeploymentsPage } from './DeploymentsPage'

type Init = { params?: { query?: Record<string, unknown> } } | undefined
const get = vi.fn<(path: string, init?: Init) => Promise<unknown>>()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: { GET: (path: string, init?: Init) => get(path, init) },
  }
})

beforeEach(() => {
  vi.useFakeTimers()
  get.mockResolvedValue({
    data: { deployments: [], perEngine: {} },
    error: undefined,
    response: { status: 200 },
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  get.mockReset()
})

let search = ''
function LocationProbe() {
  search = useLocation().search
  return null
}

/** Lets promises settle and moves the fake clock by `ms`. */
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

async function open(url: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <Link to="/deployments">All deployments</Link>
        <Link to="/deployments?name=bill">Billing</Link>
        <DeploymentsPage />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await advance(0)
}

function lastQuery(): unknown {
  return get.mock.calls.at(-1)?.[1]?.params?.query
}

function input(): HTMLInputElement {
  return screen.getByRole('textbox', { name: 'Deployment name' })
}

describe('DeploymentsPage filter field and outside URL changes', () => {
  it('empties the field when a link drops the name from the URL, and stays unfiltered', async () => {
    await open('/deployments?name=ord')
    expect(input().value).toBe('ord')
    fireEvent.click(screen.getByRole('link', { name: 'All deployments' }))
    await advance(0)
    expect(search).toBe('')
    expect(input().value).toBe('')
    expect(lastQuery()).toEqual({})
    await advance(400)
    expect(search).toBe('')
    expect(input().value).toBe('')
    expect(lastQuery()).toEqual({})
  })

  it('shows the new name when a link changes it', async () => {
    await open('/deployments?name=ord')
    fireEvent.click(screen.getByRole('link', { name: 'Billing' }))
    await advance(400)
    expect(search).toBe('?name=bill')
    expect(input().value).toBe('bill')
    expect(lastQuery()).toEqual({ name: 'bill' })
  })

  it('keeps what the user types after the page wrote the URL itself', async () => {
    await open('/deployments')
    fireEvent.change(input(), { target: { value: 'abc' } })
    await advance(400)
    expect(search).toBe('?name=abc')
    fireEvent.change(input(), { target: { value: 'abcd' } })
    await advance(0)
    expect(input().value).toBe('abcd')
    await advance(400)
    expect(search).toBe('?name=abcd')
    expect(input().value).toBe('abcd')
  })

  it('keeps a trailing space in the field when the trimmed value goes to the URL', async () => {
    await open('/deployments')
    fireEvent.change(input(), { target: { value: 'abc ' } })
    await advance(400)
    expect(search).toBe('?name=abc')
    expect(input().value).toBe('abc ')
    fireEvent.change(input(), { target: { value: 'abc d' } })
    fireEvent.submit(input().closest('form') as HTMLFormElement)
    await advance(0)
    expect(search).toBe('?name=abc+d')
    expect(input().value).toBe('abc d')
  })
})
