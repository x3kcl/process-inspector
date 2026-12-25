// @vitest-environment jsdom
// P-18 (#859): the disabled "Migrate instances…" says why, in the shared role-hint wording, and
// the button points at that reason (setup mirrors DefinitionVersionsPage.test.tsx).
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DefinitionVersionsResponse } from '../api/migrate'

vi.mock('../api/me', () => ({
  useMe: () => ({ data: { username: 'someone', role: 'OPERATOR' } }),
  roleOn: vi.fn(),
}))

let versionsData: DefinitionVersionsResponse | undefined
vi.mock('../api/migrate', async () => {
  const actual = await vi.importActual<typeof import('../api/migrate')>('../api/migrate')
  return {
    ...actual,
    useDefinitionVersions: () => ({
      isPending: versionsData === undefined,
      isError: false,
      isSuccess: versionsData !== undefined,
      data: versionsData,
    }),
  }
})
vi.mock('../api/protection', () => ({
  useProtectDefinition: () => ({ mutate: vi.fn(), isPending: false, error: undefined }),
  useUnprotectDefinition: () => ({ mutate: vi.fn(), isPending: false, error: undefined }),
}))

import { roleOn } from '../api/me'
import { DefinitionVersionsPage } from './DefinitionVersionsPage'

afterEach(() => {
  cleanup()
  versionsData = undefined
})

const TWO_RUNNING: DefinitionVersionsResponse = {
  engineId: 'engine-a',
  key: 'payment',
  latestVersion: 3,
  totalVersions: 3,
  complete: true,
  protectedDefinition: false,
  versions: [
    { definitionId: 'payment:3:c', version: 3, latest: true, runningInstanceCount: 0 },
    { definitionId: 'payment:2:b', version: 2, runningInstanceCount: 4 },
    { definitionId: 'payment:1:a', version: 1, runningInstanceCount: 1 },
  ],
}

function renderPage() {
  versionsData = TWO_RUNNING
  render(
    <MemoryRouter initialEntries={['/definitions/engine-a/payment/versions']}>
      <Routes>
        <Route path="/definitions/:engineId/:key/versions" element={<DefinitionVersionsPage />} />
      </Routes>
    </MemoryRouter>,
  )
  return screen.getAllByRole('button', { name: 'Migrate instances…' })
}

const TEXT = 'Requires ADMIN — you are OPERATOR'

describe('DefinitionVersionsPage — reason beside the disabled Migrate (P-18, #859)', () => {
  it('an OPERATOR sees the reason beside each disabled Migrate button, linked to it', () => {
    vi.mocked(roleOn).mockReturnValue('OPERATOR')
    const buttons = renderPage()

    expect(buttons).toHaveLength(2) // only the versions that have running instances
    const hintIds = buttons.map((button) => {
      expect(button.hasAttribute('disabled')).toBe(true)
      const id = button.getAttribute('aria-describedby') ?? ''
      const hint = document.getElementById(id)
      expect(hint?.textContent).toContain(TEXT)
      expect(hint?.getAttribute('role')).toBe('note')
      expect(hint?.closest('td')).toBe(button.closest('td'))
      return id
    })
    expect(new Set(hintIds).size).toBe(2) // one hint per row, no duplicate ids
  })

  it('an unknown role reads "you are unknown" (the button is disabled then too)', () => {
    vi.mocked(roleOn).mockReturnValue(null)
    const [button] = renderPage()

    const hint = document.getElementById(button.getAttribute('aria-describedby') ?? '')
    expect(hint?.textContent).toContain('Requires ADMIN — you are unknown')
  })

  it('an ADMIN gets an enabled Migrate button and no role hint', () => {
    vi.mocked(roleOn).mockReturnValue('ADMIN')
    const buttons = renderPage()

    for (const button of buttons) {
      expect(button.hasAttribute('disabled')).toBe(false)
      expect(button.hasAttribute('aria-describedby')).toBe(false)
    }
    expect(screen.queryByText(/Requires ADMIN/)).toBeNull()
  })
})
