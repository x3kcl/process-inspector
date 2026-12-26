// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { ViewChips } from './ViewChips'
import { deleteSavedView, fetchSavedViews } from '../api/queries'

vi.mock('../api/queries', async (original) => ({
  ...(await original<typeof import('../api/queries')>()),
  fetchSavedViews: vi.fn(),
  deleteSavedView: vi.fn(),
}))

afterEach(cleanup)

// #1004: a view is saved and used on the search page, so it must be removable there.
describe('ViewChips on the search page', () => {
  it('removes a saved view, and offers no removal for the built-in views', async () => {
    vi.mocked(fetchSavedViews)
      .mockResolvedValueOnce([{ id: 7, name: 'Failing orders', search: 'status=FAILED' }])
      .mockResolvedValue([])
    vi.mocked(deleteSavedView).mockResolvedValue(undefined)
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ViewChips currentSearch="status=FAILED" />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const strip = screen.getByRole('navigation', { name: 'Views' })
    const mine = await within(strip).findByRole('link', { name: 'Failing orders' })
    expect(mine.getAttribute('aria-current')).toBe('true')

    const removals = within(strip).queryAllByRole('button')
    expect(removals.map((b) => b.getAttribute('aria-label'))).toEqual([
      'delete view Failing orders',
    ])
    removals.forEach((b) => fireEvent.click(b))

    await waitFor(() => {
      expect(within(strip).queryByRole('link', { name: 'Failing orders' })).toBeNull()
    })
    expect(vi.mocked(deleteSavedView)).toHaveBeenCalledExactlyOnceWith(7)
  })
})
