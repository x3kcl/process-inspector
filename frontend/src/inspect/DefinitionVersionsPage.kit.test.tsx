// @vitest-environment jsdom
// Issue #916 (P-31r1): the version list is a kit DataTable — named after the process key and
// sortable by version and by running count (setup mirrors DefinitionVersionsPage.roleHint.test.tsx).
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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

// Newest first, the order the BFF sends. Counts are picked so that text order differs from
// numeric order ('12' < '4' as strings).
const VERSIONS: DefinitionVersionsResponse = {
  engineId: 'engine-a',
  key: 'payment',
  latestVersion: 3,
  totalVersions: 3,
  complete: true,
  protectedDefinition: false,
  versions: [
    { definitionId: 'payment:3:c', version: 3, latest: true, runningInstanceCount: 12 },
    { definitionId: 'payment:2:b', version: 2, name: 'Payment', runningInstanceCount: 0 },
    { definitionId: 'payment:1:a', version: 1, runningInstanceCount: 4 },
  ],
}

function renderPage() {
  vi.mocked(roleOn).mockReturnValue('ADMIN')
  versionsData = VERSIONS
  render(
    <MemoryRouter initialEntries={['/definitions/engine-a/payment/versions']}>
      <Routes>
        <Route path="/definitions/:engineId/:key/versions" element={<DefinitionVersionsPage />} />
      </Routes>
    </MemoryRouter>,
  )
  return screen.getByRole('table', { name: 'Versions of payment' })
}

/** The Version cell of each body row, top to bottom. */
function versionOrder(table: HTMLElement): (string | null)[] {
  return within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell')[0].textContent)
}

describe('DefinitionVersionsPage on the kit (#916)', () => {
  it('names the table after the key and keeps the order the BFF sent until a header is clicked', () => {
    const table = renderPage()

    expect(versionOrder(table)).toEqual(['v3 latest', 'v2', 'v1'])
    expect(
      within(table).getByRole('columnheader', { name: 'Running' }).getAttribute('aria-sort'),
    ).toBe('none')
    expect(
      within(table).getByRole('columnheader', { name: 'Actions' }).hasAttribute('aria-sort'),
    ).toBe(false)
  })

  it('sorts by running count, by value', () => {
    const table = renderPage()
    const running = within(table).getByRole('columnheader', { name: 'Running' })

    fireEvent.click(within(running).getByRole('button'))

    expect(running.getAttribute('aria-sort')).toBe('ascending')
    expect(versionOrder(table)).toEqual(['v2', 'v1', 'v3 latest'])
  })

  it('sorts by version number', () => {
    const table = renderPage()
    const version = within(table).getByRole('columnheader', { name: 'Version' })

    fireEvent.click(within(version).getByRole('button'))

    expect(version.getAttribute('aria-sort')).toBe('ascending')
    expect(versionOrder(table)).toEqual(['v1', 'v2', 'v3 latest'])
  })

  it('keeps the row actions with their row after a sort', () => {
    const table = renderPage()

    fireEvent.click(
      within(within(table).getByRole('columnheader', { name: 'Running' })).getByRole('button'),
    )

    const rows = within(table).getAllByRole('row').slice(1)
    expect(within(rows[0]).queryByRole('link', { name: 'View instances' })).toBeNull() // 0 running
    expect(within(rows[2]).getByRole('link', { name: 'View instances' }).getAttribute('href')).toBe(
      '/search?engineId=engine-a&processDefinitionId=payment%3A3%3Ac',
    )
  })
})
