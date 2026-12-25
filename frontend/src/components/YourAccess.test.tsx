// @vitest-environment jsdom
// #934 (P-41b): the role label in the identity strip is a button that opens "Your access": the
// user's highest role, the role per engine, the two fleet grants and one line per ladder role.
// Everything comes from GET /api/me, which is already cached; no new request.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const PAT = {
  username: 'pat',
  role: 'RESPONDER',
  engineRoles: { 'eng-a': 'OPERATOR', 'eng-b': 'VIEWER' },
  registryAdmin: false,
  accessAdmin: true,
}
let me: unknown = PAT

vi.mock('../api/auth', () => ({ clearBasicAuth: vi.fn() }))
vi.mock('../api/client', () => ({ postLogout: vi.fn() }))
vi.mock('../api/session', () => ({ setSignedOut: vi.fn() }))
vi.mock('../api/me', () => ({ useMe: () => ({ data: me }) }))

import { IdentityStrip } from './IdentityStrip'

afterEach(cleanup)

function renderStrip() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <IdentityStrip />
      <p>page content</p>
    </QueryClientProvider>,
  )
}

const identity = () => screen.getByRole('group', { name: 'Signed-in identity' })
const button = () => within(identity()).getByRole('button', { name: /^Your access/ })
const panel = () => screen.getByRole('region', { name: 'Your access' })
/** The text of every list item or definition row of the panel, whitespace collapsed. */
const rows = () =>
  Array.from(panel().querySelectorAll('li'), (el) => el.textContent.replace(/\s+/g, ' '))

describe('Your access panel (#934)', () => {
  it('the role label is a closed disclosure button', () => {
    me = PAT
    renderStrip()

    expect(button().textContent).toContain('(RESPONDER)')
    expect(button().getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('region', { name: 'Your access' })).toBeNull()
  })

  it('a click shows the highest role, the role per engine and both fleet grants', () => {
    me = PAT
    renderStrip()

    fireEvent.click(button())

    expect(button().getAttribute('aria-expanded')).toBe('true')
    expect(button().getAttribute('aria-controls')).toBe(panel().id)
    expect(rows()).toEqual(
      expect.arrayContaining([
        'Highest role: RESPONDER',
        'eng-a: OPERATOR',
        'eng-b: VIEWER',
        'Registry admin: no',
        'Access admin: yes',
      ]),
    )
  })

  it('explains each ladder role in one line, lowest first', () => {
    me = PAT
    renderStrip()
    fireEvent.click(button())

    const terms = Array.from(panel().querySelectorAll('dt'), (dt) => dt.textContent)
    expect(terms).toEqual(['VIEWER', 'RESPONDER', 'OPERATOR', 'ADMIN'])
    const lines = Array.from(panel().querySelectorAll('dd'), (dd) => dd.textContent)
    expect(lines).toHaveLength(4)
    expect(lines.every((line) => line.trim().length > 10)).toBe(true)
    expect(new Set(lines).size).toBe(4)
  })

  it('Escape closes the panel and puts focus back on the button', () => {
    me = PAT
    renderStrip()
    fireEvent.click(button())

    fireEvent.keyDown(panel(), { key: 'Escape' })

    expect(screen.queryByRole('region', { name: 'Your access' })).toBeNull()
    expect(button().getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(button())
  })

  it('a click outside closes it, a click inside does not', () => {
    me = PAT
    renderStrip()
    fireEvent.click(button())

    fireEvent.mouseDown(panel())
    expect(button().getAttribute('aria-expanded')).toBe('true')

    fireEvent.mouseDown(screen.getByText('page content'))
    expect(screen.queryByRole('region', { name: 'Your access' })).toBeNull()
  })

  it('a second click on the button closes it', () => {
    me = PAT
    renderStrip()
    fireEvent.click(button())
    fireEvent.click(button())

    expect(screen.queryByRole('region', { name: 'Your access' })).toBeNull()
  })

  it('a fleet grant the BFF did not send reads "no"; engines are listed by id', () => {
    me = { username: 'vi', role: 'VIEWER', engineRoles: { zeta: 'VIEWER', alpha: 'VIEWER' } }
    renderStrip()
    fireEvent.click(button())

    expect(rows()).toEqual([
      'Highest role: VIEWER',
      'alpha: VIEWER',
      'zeta: VIEWER',
      'Registry admin: no',
      'Access admin: no',
    ])
  })

  it('a user without a role gets no button', () => {
    me = { ...PAT, role: '', engineRoles: {} }
    renderStrip()

    expect(identity().textContent).toContain('pat')
    expect(within(identity()).queryByRole('button', { name: /Your access/ })).toBeNull()
    expect(identity().textContent).not.toContain('()')
  })
})
