// @vitest-environment jsdom
// #994: the retry dialog names what it leaves out, and the card keeps the result of a retry
// that was started from it.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import type { EngineDto, ErrorGroup } from '../api/model'
import { OpsDrawerProvider } from '../ops/drawerState'
import { ErrorGroupCard } from './ErrorGroupCard'

const DONE = {
  id: 'job-9',
  verb: 'retry-job',
  state: 'COMPLETED',
  submittedAt: '2026-12-26T10:00:00Z',
  totalItems: 15,
  tallies: { ok: 14, skipped_protected: 1 },
}
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  const answer = (data: unknown) =>
    Promise.resolve({ data, error: undefined, response: { status: 200 } })
  return {
    ...actual,
    api: { GET: () => answer(DONE), POST: () => answer({ ...DONE, state: 'PENDING' }) },
  }
})
vi.mock('../components/toast', () => ({ useToast: () => () => undefined }))
vi.mock('../api/me', async () => {
  const actual = await vi.importActual<typeof import('../api/me')>('../api/me')
  return { ...actual, useMe: () => ({ data: { username: 'op', role: 'ADMIN' } }) }
})

afterEach(cleanup)

const group: ErrorGroup = {
  signatureHash: 'sig-1',
  algoVersion: 1,
  exceptionClass: 'java.net.SocketTimeoutException',
  normalizedMessage: 'connect timed out',
  total: 15,
  countsByEngine: { dev: { 'payment:v3': 15 } },
}
const dev: EngineDto = { id: 'dev', name: 'Orders DEV', environment: 'dev', mode: 'READ_WRITE' }

function openDialog() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <OpsDrawerProvider>
          <ErrorGroupCard
            group={group}
            enginesById={new Map([['dev', dev]])}
            lowerBound={false}
            asOf={undefined}
          />
        </OpsDrawerProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Retry group' }))
  return screen.getByRole('dialog')
}

it('the dialog says that protected cases are skipped', () => {
  expect(openDialog().textContent).toContain('Protected cases in this group are skipped.')
})

it('the card shows the result of the retry until it is dismissed', async () => {
  const dialog = openDialog()
  fireEvent.change(within(dialog).getByLabelText(/Why are you doing this/), {
    target: { value: 'upstream is back, OPS-42' },
  })
  fireEvent.click(within(dialog).getByRole('button', { name: /^Retry group — payment v3/ }))

  const card = screen.getByRole('article')
  await waitFor(() => {
    expect(card.textContent).toContain('14 re-queued, 1 skipped: protected, 0 failed')
  })
  const state = within(card).getByRole('link', { name: 'See the current state' })
  expect(state.getAttribute('href')).toContain('signature=sig-1')

  fireEvent.click(within(card).getByRole('button', { name: 'Dismiss' }))
  expect(card.textContent).not.toContain('14 re-queued')
})
