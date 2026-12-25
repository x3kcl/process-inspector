// @vitest-environment jsdom
// P-18 (#859): /admin/housekeeping is ADMIN-only on the BFF. A lower role gets the reason instead
// of a form that can only answer 403; an unknown role stays optimistic (the BFF is the gate).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HousekeepingPage } from './HousekeepingPage'

let me: { data?: { username: string; role?: string } } = {}
vi.mock('../api/me', async () => {
  const actual = await vi.importActual<typeof import('../api/me')>('../api/me')
  return { ...actual, useMe: () => me }
})
vi.mock('../components/toast', () => ({ useToast: () => vi.fn() }))

afterEach(cleanup)

function renderAs(role: string | undefined, loaded = true) {
  me = loaded ? { data: { username: 'someone', role } } : {}
  render(
    <QueryClientProvider client={new QueryClient()}>
      <HousekeepingPage />
    </QueryClientProvider>,
  )
}

describe('HousekeepingPage role gate (P-18, #859)', () => {
  it.each(['VIEWER', 'RESPONDER', 'OPERATOR'])('a %s sees the reason and no form', (role) => {
    renderAs(role)
    expect(screen.queryByRole('note')?.textContent).toContain(`Requires ADMIN — you are ${role}`)
    expect(screen.queryByRole('button', { name: 'Preview' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Delete history/ })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Delete completed history' })).not.toBeNull()
  })

  it('a signed-in user without a ladder role sees "you are unknown" and no form', () => {
    renderAs(undefined)
    expect(screen.queryByRole('note')?.textContent).toContain('Requires ADMIN — you are unknown')
    expect(screen.queryByRole('button', { name: 'Preview' })).toBeNull()
  })

  it('an ADMIN gets the form and no hint', () => {
    renderAs('ADMIN')
    expect(screen.getByRole('button', { name: 'Preview' })).not.toBeNull()
    expect(screen.queryByRole('note')).toBeNull()
  })

  it('while the identity is not loaded the form stays (never gate on a guess)', () => {
    renderAs(undefined, false)
    expect(screen.getByRole('button', { name: 'Preview' })).not.toBeNull()
    expect(screen.queryByRole('note')).toBeNull()
  })
})
