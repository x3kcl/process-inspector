// @vitest-environment jsdom
// #934 (P-41b): the landing page says what the product is, in one line, in every state of the
// page (loading, failed, loaded).
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const SUBTITLE = 'Find, explain and fix stuck Flowable process instances across engines.'

let triage: unknown
vi.mock('./useTriage', () => ({
  useTriage: () => triage,
  useTriageTrends: () => ({ data: undefined }),
}))
vi.mock('../api/useEngines', () => ({ useEngines: () => ({ data: [] }) }))
vi.mock('../views/SavedViewsSection', () => ({ SavedViewsSection: () => null }))
vi.mock('./LeakViewsSection', () => ({ LeakViewsSection: () => null }))
vi.mock('./StatusCounts', () => ({ StatusCounts: () => null }))

import { TriagePage } from './TriagePage'

afterEach(cleanup)

const subtitles = () => screen.getAllByText(SUBTITLE)

describe('Triage page subtitle (#934)', () => {
  it('shows on the loaded page, once, as a paragraph', () => {
    triage = {
      isPending: false,
      isError: false,
      isFetching: false,
      data: { asOf: '2026-12-01T10:00:00Z', engines: [], perEngine: [], errorGroups: [] },
    }
    render(<TriagePage />)

    expect(screen.getByText(/No failure groups/)).toBeTruthy()
    expect(subtitles().map((el) => el.tagName)).toEqual(['P'])
  })

  it('shows while the aggregation is loading', () => {
    triage = { isPending: true, isError: false, isFetching: true, data: undefined }
    render(<TriagePage />)

    expect(screen.getByText('Aggregating across engines…')).toBeTruthy()
    expect(subtitles().map((el) => el.tagName)).toEqual(['P'])
  })

  it('shows when the aggregation failed', () => {
    triage = {
      isPending: false,
      isError: true,
      isFetching: false,
      data: undefined,
      error: new Error('boom'),
    }
    render(<TriagePage />)

    expect(screen.getByRole('alert').textContent).toContain('boom')
    expect(subtitles().map((el) => el.tagName)).toEqual(['P'])
  })
})
