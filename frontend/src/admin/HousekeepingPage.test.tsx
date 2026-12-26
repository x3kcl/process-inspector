// @vitest-environment jsdom
// P-10 (#858): the typed count is an attestation — the page never fills it in, a delete needs a
// fresh preview of exactly the filter on screen, and the confirm is the shared guarded modal
// (PROD band + typed count on a production scope, no count at all otherwise).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OpsDrawerProvider } from '../ops/drawerState'
import { HousekeepingPage } from './HousekeepingPage'

const post = vi.fn()
const get = vi.fn()
const toast = vi.fn()
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    api: {
      POST: (...args: unknown[]) => post(...args) as unknown,
      GET: (...args: unknown[]) => get(...args) as unknown,
    },
  }
})
vi.mock('../components/toast', () => ({ useToast: () => toast }))
vi.mock('../api/me', async () => {
  const actual = await vi.importActual<typeof import('../api/me')>('../api/me')
  return { ...actual, useMe: () => ({ data: { username: 'admin', role: 'ADMIN' } }) }
})

const PREVIEW = '/api/bulk/history/preview'
const SUBMIT = '/api/bulk/history'
const REASON = 'retention run, ticket OPS-42'

afterEach(() => {
  cleanup()
  post.mockReset()
  get.mockReset()
  toast.mockReset()
})

interface Answers {
  previews: { count: number; prodInScope: boolean; capped?: boolean }[]
  submit?: { data?: unknown; error?: unknown; status: number }
}

/** Preview answers are served in order (the last one repeats); submit answers once configured. */
function answer({ previews, submit }: Answers) {
  let previewCalls = 0
  get.mockResolvedValue({
    data: {
      id: 'job-1',
      verb: 'delete-history',
      state: 'COMPLETED',
      submittedAt: '2026-12-26T10:00:00Z',
      totalItems: 7,
      tallies: { ok: 5, skipped_protected: 1, failed: 1 },
    },
    error: undefined,
    response: { status: 200 },
  })
  post.mockImplementation((path: string) => {
    if (path === PREVIEW) {
      const page = previews[Math.min(previewCalls, previews.length - 1)]
      previewCalls += 1
      return Promise.resolve({ data: page, error: undefined, response: { status: 200 } })
    }
    const result = submit ?? { data: { id: 'job-1' }, status: 200 }
    return Promise.resolve({
      data: result.data,
      error: result.error,
      response: { status: result.status },
    })
  })
}

function renderPage() {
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
}

const deleteButton = () => screen.getByRole('button', { name: /^Delete history/ })
const callsTo = (path: string) =>
  post.mock.calls.filter((call) => call[0] === path) as [
    string,
    { body: Record<string, unknown> },
  ][]

async function previewFor(definitionKey: string, matchText: RegExp) {
  fireEvent.change(screen.getByLabelText(/Definition key/), { target: { value: definitionKey } })
  fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
  await screen.findByText(matchText)
}

async function openConfirm() {
  fireEvent.click(deleteButton())
  return screen.findByRole('dialog')
}

describe('HousekeepingPage (P-10, #858)', () => {
  it('never fills the previewed count into any field', async () => {
    answer({ previews: [{ count: 7, prodInScope: true }] })
    renderPage()
    await previewFor('payment', /7 match/)

    expect(screen.queryByDisplayValue('7')).toBeNull()

    const dialog = await openConfirm()
    expect(screen.queryByDisplayValue('7')).toBeNull()
    expect(within(dialog).getByLabelText<HTMLInputElement>(/Type 7/).value).toBe('')
  })

  it('cannot delete without a preview, and can open the confirm once one exists', async () => {
    answer({ previews: [{ count: 7, prodInScope: false }] })
    renderPage()

    expect(deleteButton().hasAttribute('disabled')).toBe(true)

    await previewFor('payment', /7 match/)
    expect(deleteButton().hasAttribute('disabled')).toBe(false)
    expect(callsTo(SUBMIT)).toHaveLength(0)
  })

  it('editing a filter after the preview drops the preview and disables the delete', async () => {
    answer({ previews: [{ count: 7, prodInScope: false }] })
    renderPage()
    await previewFor('payment', /7 match/)

    fireEvent.change(screen.getByLabelText(/Definition key/), { target: { value: 'payment2' } })

    expect(screen.queryByText(/7 match/)).toBeNull()
    expect(deleteButton().hasAttribute('disabled')).toBe(true)
  })

  it.each([
    ['Scope', 'cmmn'],
    ['Version', '3'],
    ['Business key', 'ORDER-1'],
    ['Ended before', '2026-01-01T00:00'],
  ])('editing %s after the preview drops the preview too', async (label, value) => {
    answer({ previews: [{ count: 7, prodInScope: false }] })
    renderPage()
    await previewFor('payment', /7 match/)

    fireEvent.change(screen.getByLabelText(new RegExp(label)), { target: { value } })

    expect(screen.queryByText(/7 match/)).toBeNull()
    expect(deleteButton().hasAttribute('disabled')).toBe(true)
  })

  it('a production scope confirms in a PROD dialog that needs the exact typed count', async () => {
    answer({ previews: [{ count: 7, prodInScope: true }] })
    renderPage()
    await previewFor('payment', /7 match/)
    const dialog = await openConfirm()

    expect(within(dialog).getByText('PROD')).not.toBeNull()
    expect(dialog.classList.contains('env-band-prod')).toBe(true)

    const confirm = within(dialog).getByRole('button', { name: /^Delete 7 / })
    const typed = within(dialog).getByLabelText(/Type 7/)
    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: REASON } })
    expect(confirm.hasAttribute('disabled')).toBe(true) // reason alone, count still empty

    fireEvent.change(typed, { target: { value: '6' } })
    expect(confirm.hasAttribute('disabled')).toBe(true)
    fireEvent.change(typed, { target: { value: '8' } })
    expect(confirm.hasAttribute('disabled')).toBe(true)
    fireEvent.change(typed, { target: { value: '7' } })
    expect(confirm.hasAttribute('disabled')).toBe(false)

    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: 'too short' } })
    expect(confirm.hasAttribute('disabled')).toBe(true) // 9 characters: the floor is 10
    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: REASON } })

    fireEvent.click(confirm)
    await waitFor(() => {
      expect(callsTo(SUBMIT)).toHaveLength(1)
    })
    expect(callsTo(SUBMIT)[0][1].body).toMatchObject({
      scope: 'bpmn',
      definitionKey: 'payment',
      reason: REASON,
      confirmedCount: 7,
    })
    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith({ kind: 'success', text: 'Housekeeping job-1 queued.' })
    })
    // The dialog closes and the spent preview is gone: a second delete needs a second preview.
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(deleteButton().hasAttribute('disabled')).toBe(true)
  })

  it('a non-production scope asks for no count and sends none', async () => {
    answer({ previews: [{ count: 7, prodInScope: false }] })
    renderPage()
    await previewFor('payment', /7 match/)
    const dialog = await openConfirm()

    expect(within(dialog).queryByText('PROD')).toBeNull()
    expect(within(dialog).queryByLabelText(/Type 7/)).toBeNull()

    const confirm = within(dialog).getByRole('button', { name: /^Delete 7 / })
    expect(confirm.hasAttribute('disabled')).toBe(true)
    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: REASON } })
    expect(confirm.hasAttribute('disabled')).toBe(false)

    fireEvent.click(confirm)
    await waitFor(() => {
      expect(callsTo(SUBMIT)).toHaveLength(1)
    })
    const body = callsTo(SUBMIT)[0][1].body
    expect(body.confirmedCount).toBeUndefined()
    expect(body.reason).toBe(REASON)
  })

  it('keeps the result of the delete on the page until it is dismissed (#994)', async () => {
    answer({ previews: [{ count: 7, prodInScope: false }] })
    renderPage()
    await previewFor('payment', /7 match/)
    const dialog = await openConfirm()
    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: REASON } })
    fireEvent.click(within(dialog).getByRole('button', { name: /^Delete 7 / }))

    await waitFor(() => {
      expect(document.body.textContent).toContain(
        'Finished: 5 deleted, 1 skipped: protected, 1 failed.',
      )
    })
    expect(get).toHaveBeenCalledWith('/api/bulk/{id}', { params: { path: { id: 'job-1' } } })

    await previewFor('payment', /7 match/) // the next preview does not take the result away
    expect(document.body.textContent).toContain('5 deleted')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(document.body.textContent).not.toContain('5 deleted')
  })

  it('a preview with zero matches cannot be deleted', async () => {
    answer({ previews: [{ count: 0, prodInScope: false }] })
    renderPage()
    await previewFor('payment', /0 match/)

    expect(deleteButton().hasAttribute('disabled')).toBe(true)
  })

  it('a capped preview cannot be deleted', async () => {
    answer({ previews: [{ count: 5000, prodInScope: false, capped: true }] })
    renderPage()
    await previewFor('payment', /At least 5000 match/)

    expect(deleteButton().hasAttribute('disabled')).toBe(true)
  })

  it('a count drift shows the refusal, and refreshing re-previews and empties the typed count', async () => {
    answer({
      previews: [
        { count: 7, prodInScope: true },
        { count: 5, prodInScope: true },
      ],
      submit: {
        status: 409,
        error: {
          code: 'bulk-count-drift',
          detail: 'The scope now resolves to 5 instances (you confirmed 7).',
          outcome: 'refused',
          confirmedCount: 7,
          actualCount: 5,
        },
      },
    })
    renderPage()
    await previewFor('payment', /7 match/)
    const dialog = await openConfirm()
    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: REASON } })
    fireEvent.change(within(dialog).getByLabelText(/Type 7/), { target: { value: '7' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /^Delete 7 / }))

    expect((await within(dialog).findByRole('alert')).textContent).toContain('now resolves to 5')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Refresh the count' }))

    const retyped = await within(dialog).findByLabelText(/Type 5/)
    expect((retyped as HTMLInputElement).value).toBe('')
    expect(callsTo(PREVIEW)).toHaveLength(2)
    expect(
      within(dialog)
        .getByRole('button', { name: /^Delete 5 / })
        .hasAttribute('disabled'),
    ).toBe(true)
  })
})
