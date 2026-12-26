import { useEffect, useState } from 'react'
import type { SubmitEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { clearBasicAuth, setBasicAuth } from '../api/auth'
import { ApiError } from '../api/client'
import { fetchMe } from '../api/me'
import { setSignedOut } from '../api/session'

/**
 * The public demo users this deployment wants named (#861), [] when it names none. A raw fetch: the
 * endpoint answers before sign-in and is not part of the typed contract. The hint is optional, so
 * every failure means "no hint".
 */
async function fetchDemoUsers(): Promise<string[]> {
  try {
    const response = await fetch('/api/signin-hint')
    if (!response.ok) return []
    const body = (await response.json()) as { users?: string[] } | null
    return body?.users ?? []
  } catch {
    return []
  }
}

/**
 * Dev-chain sign-in (SecurityConfig !oidc profile): credentials are validated with GET /api/me —
 * open to every signed-in user, so a user with no role gets in and sees the no-access state
 * (#758) — then every query re-runs. Shown whenever any query answers 401.
 */
export function SignIn() {
  const queryClient = useQueryClient()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [demoUsers, setDemoUsers] = useState<string[]>([])

  useEffect(() => {
    void fetchDemoUsers().then(setDemoUsers)
  }, [])

  // React 19 types deprecate FormEvent in favor of SubmitEvent for a form's onSubmit.
  const submit = (event: SubmitEvent) => {
    event.preventDefault()
    setBusy(true)
    setMessage(null)
    setBasicAuth(username, password)
    void fetchMe()
      .then(async () => {
        // Clear any explicit sign-out state (usability W3) BEFORE the refetch, so the form
        // dismisses the moment the credentials validate — not only on a 401 recovery.
        setSignedOut(false)
        await queryClient.invalidateQueries()
      })
      .catch((error: unknown) => {
        clearBasicAuth()
        setMessage(
          error instanceof ApiError && error.status === 401
            ? 'Invalid credentials'
            : error instanceof Error
              ? error.message
              : 'Sign-in failed',
        )
      })
      .finally(() => {
        setBusy(false)
      })
  }

  return (
    <div className="signin-backdrop">
      <form className="signin" aria-labelledby="signin-title" onSubmit={submit}>
        <h2 id="signin-title">Sign in</h2>
        <label>
          Username
          <input
            value={username}
            onChange={(e) => {
              setUsername(e.target.value)
            }}
            autoComplete="username"
            autoFocus
          />
        </label>
        <label>
          Password
          <input
            type="password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value)
            }}
            autoComplete="current-password"
          />
        </label>
        {message !== null && (
          <p className="signin-error" role="alert">
            {message}
          </p>
        )}
        <button type="submit" className="primary" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        {demoUsers.length > 0 && (
          <p className="muted">
            Demo accounts: {demoUsers.join(', ')}. The password is in the{' '}
            <a
              href="https://github.com/x3kcl/process-inspector#readme"
              target="_blank"
              rel="noopener noreferrer"
            >
              README
            </a>
            .
          </p>
        )}
      </form>
    </div>
  )
}
