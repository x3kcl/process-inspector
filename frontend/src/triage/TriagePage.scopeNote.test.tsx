// @vitest-environment jsdom
// #996: the note about CMMN jobs says in plain words what is missing on this page, why, and
// where the reader finds it.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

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

function noteFor(perEngine: Record<string, unknown>): string {
  triage = {
    isPending: false,
    isError: false,
    isFetching: false,
    data: { asOf: '2026-12-01T10:00:00Z', engines: [], perEngine, errorGroups: [] },
  }
  render(<TriagePage />)
  return screen.getByRole('note').textContent
}

it('says that only BPMN failures are listed and where the CMMN jobs are', () => {
  const note = noteFor({ 'engine-a': { ok: true, outOfScopeDeadletters: 2 } })

  expect(note).toContain('2 failed CMMN jobs')
  expect(note).toContain('This page lists failures of BPMN processes only')
  expect(note).toContain('dead-letter count')
  expect(note).not.toContain('out of scope')
  expect(note).not.toContain('triaged')
  expect(screen.getByRole('button', { name: 'View jobs' })).toBeTruthy()
})

it('keeps the singular and the lower bound', () => {
  expect(noteFor({ a: { ok: true, outOfScopeDeadletters: 1 } })).toContain('1 failed CMMN job.')
  cleanup()
  expect(
    noteFor({
      a: { ok: true, outOfScopeDeadletters: 3, dlqScan: 'truncated@3', deadletterTruncated: true },
    }),
  ).toContain('≥3 failed CMMN jobs.')
})
