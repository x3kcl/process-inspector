// @vitest-environment jsdom
// P-31-task (#906), fix round: Enter must apply the text filters at once in a real browser.
// Browsers submit a form on Enter only when it holds a submit button or exactly one text
// field; this form holds three text fields, so it needs the button. jsdom does not model the
// Enter key, so this pins the precondition (a submit button inside the filter form) and that
// submitting through it asks at once, without waiting for the typing pause.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TaskBrowsePage } from './TaskBrowsePage'

type Init = { params?: { query?: Record<string, unknown> } } | undefined
const get = vi.fn<(path: string, init?: Init) => Promise<unknown>>()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: { GET: (path: string, init?: Init) => get(path, init) },
  }
})
vi.mock('../api/bulk', () => ({ submitBulk: vi.fn() }))
vi.mock('../components/toast', () => ({ useToast: () => vi.fn() }))

beforeEach(() => {
  vi.useFakeTimers()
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

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

describe('TaskBrowsePage filter form and the Enter key', () => {
  it('holds a submit button, and submitting through it applies the typed filter at once', async () => {
    get.mockResolvedValue({
      data: { rows: [], cappedEngines: [] },
      error: undefined,
      response: { status: 200 },
    })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/task-browser']}>
          <TaskBrowsePage />
          <LocationProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await advance(0)
    const assignee: HTMLInputElement = screen.getByLabelText('Assignee')
    const form = assignee.closest('form') as HTMLFormElement
    const submitButtons = Array.from(form.querySelectorAll('button')).filter(
      (button) => button.type === 'submit',
    )
    expect(submitButtons.map((button) => button.textContent)).toEqual(['Apply filters'])

    fireEvent.change(assignee, { target: { value: 'kermit' } })
    fireEvent.click(submitButtons[0])
    await advance(0)
    expect(search).toBe('?assignee=kermit')
    expect(get.mock.calls.at(-1)?.[1]?.params?.query).toMatchObject({ assignee: 'kermit' })
  })
})
