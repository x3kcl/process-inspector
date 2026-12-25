// @vitest-environment jsdom
// P-18 (#859): the role-gate sentence has one source, and the hint renders it as the existing
// ActionHint note (no new visual variant).
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { RoleHint, requiresRoleText } from './RoleHint'

afterEach(cleanup)

describe('requiresRoleText (P-18, #859)', () => {
  it('names the floor and the role held', () => {
    expect(requiresRoleText('ADMIN', 'VIEWER')).toBe('Requires ADMIN — you are VIEWER')
    expect(requiresRoleText('OPERATOR', 'RESPONDER')).toBe('Requires OPERATOR — you are RESPONDER')
  })

  it.each([[undefined], [null], ['']])('says "unknown" when the role is %j', (role) => {
    expect(requiresRoleText('ADMIN', role)).toBe('Requires ADMIN — you are unknown')
  })
})

describe('RoleHint (P-18, #859)', () => {
  it('renders the sentence as a gate-toned note carrying the given id', () => {
    render(<RoleHint id="why" floor="ADMIN" role="VIEWER" />)
    const note = screen.queryByRole('note')
    expect(note?.textContent).toContain('Requires ADMIN — you are VIEWER')
    expect(note?.id).toBe('why')
    expect(note?.className).toBe('action-hint action-hint-gate')
  })
})
