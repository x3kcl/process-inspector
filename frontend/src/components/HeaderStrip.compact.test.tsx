// @vitest-environment jsdom
// P-42a (#953): the engine strip is one line on every route except home, so lists and detail
// pages start higher. Home ('/') keeps the full cards: that is where the lanes are read.
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useEngines } from '../api/useEngines'
import { HeaderStrip } from './HeaderStrip'

vi.mock('../api/useEngines', () => ({
  useEngines: vi.fn(),
}))

afterEach(() => {
  cleanup()
})

function stripClassAt(path: string): string {
  vi.mocked(useEngines).mockReturnValue({
    data: [{ id: 'eng1', name: 'Payments DEV', environment: 'dev', reachable: true }],
    error: null,
    isPending: false,
  } as ReturnType<typeof useEngines>)
  render(
    <MemoryRouter initialEntries={[path]}>
      <HeaderStrip />
    </MemoryRouter>,
  )
  return screen.getByRole('group', { name: 'Engine health' }).className
}

describe('HeaderStrip compact mode (#953)', () => {
  it.each([
    '/search',
    '/search?status=FAILED',
    '/jobs',
    '/audit',
    '/definitions/eng1/k/versions',
    '/admin/engines',
    '/inspect/e/i',
  ])('is the one-line strip at %s', (path) => {
    expect(stripClassAt(path)).toBe('engine-strip engine-strip-compact')
  })

  it('keeps the full cards on home', () => {
    expect(stripClassAt('/')).toBe('engine-strip')
  })

  it('keeps the full cards on home with a query string', () => {
    expect(stripClassAt('/?env=prod')).toBe('engine-strip')
  })
})
