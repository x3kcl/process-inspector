// @vitest-environment jsdom
// P-19b (#861): a deployment with public demo users names them under the sign-in form. The hint
// carries names only — the password is in the README — and the form works the same without it.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SignIn } from './SignIn'

const fetchStub = vi.fn<typeof fetch>()

function renderSignIn(answer: () => Promise<Response>) {
  fetchStub.mockImplementation(answer)
  vi.stubGlobal('fetch', fetchStub)
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SignIn />
    </QueryClientProvider>,
  )
}

/** Lets the hint request and everything chained to it settle. */
async function settled() {
  await vi.waitFor(() => {
    expect(fetchStub).toHaveBeenCalledTimes(1)
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
}

afterEach(() => {
  cleanup()
  fetchStub.mockReset()
  vi.unstubAllGlobals()
})

describe('SignIn — demo accounts hint (#861)', () => {
  it('names the public users and says where the password is', async () => {
    renderSignIn(() =>
      Promise.resolve(Response.json({ users: ['viewer', 'responder', 'operator'] })),
    )
    const hint = await screen.findByText(/^Demo accounts:/)
    expect(hint.textContent).toBe(
      'Demo accounts: viewer, responder, operator. The password is in the README.',
    )
    expect(screen.getByRole('link', { name: 'README' }).getAttribute('href')).toBe(
      'https://github.com/x3kcl/process-inspector#readme',
    )
    expect(fetchStub.mock.calls.map((call) => call[0])).toEqual(['/api/signin-hint'])
  })

  it.each([
    ['the endpoint is off', () => Promise.resolve(new Response(null, { status: 404 }))],
    ['the request fails', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['the body is not JSON', () => Promise.resolve(new Response('<!doctype html>'))],
    ['the body names no user', () => Promise.resolve(Response.json([]))],
  ])('shows the plain form when %s', async (_case, answer) => {
    renderSignIn(answer)
    await settled()
    expect(screen.queryByText(/Demo accounts/)).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Sign in' }).disabled).toBe(false)
  })
})
