// @vitest-environment jsdom
// P-16 (#854): from the error-card link (FAILED + RETRYING) the filter-scope retry is
// blocked. The bar offers "Narrow to FAILED" next to it: one click re-runs the same search
// with FAILED alone and the class-wide retry is enabled — without ticking rows by hand.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useSearchParams } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MeDto } from '../api/me'
import type { SearchRequest } from '../api/model'
import { decodeSearch, encodeSearch } from '../search/urlState'
import { BulkBar } from './BulkBar'

afterEach(cleanup)

const cardLink: SearchRequest = {
  engineIds: ['engine-a', 'engine-b'],
  statuses: ['FAILED', 'RETRYING'],
  signatureHash: 'sig-1',
  signatureAlgoVersion: 3,
  sortBy: 'failureTime',
}
const OTHER_SEARCH = encodeSearch({ statuses: ['FAILED'], processDefinitionKey: 'orders' })

/** The URL is the criteria, as on SearchPage. */
function Harness({ me }: { me: MeDto | undefined }) {
  const [params, setParams] = useSearchParams()
  return (
    <>
      <BulkBar
        selected={[]}
        failedEngines={[]}
        truncated={false}
        onSubmitted={vi.fn()}
        criteria={decodeSearch(params)}
        matchTotal={12}
        visibleCount={12}
        engines={[{ id: 'engine-a' }, { id: 'engine-b' }]}
        me={me}
      />
      <output data-testid="url">{params.toString()}</output>
      <button
        type="button"
        onClick={() => {
          setParams(OTHER_SEARCH)
        }}
      >
        another search
      </button>
    </>
  )
}

function renderAt(request: SearchRequest, extraParams = '', me?: MeDto) {
  render(
    <MemoryRouter initialEntries={[`/search?${encodeSearch(request).toString()}${extraParams}`]}>
      <Harness me={me} />
    </MemoryRouter>,
  )
  fireEvent.click(screen.getByRole('button', { name: /Select all ~12 matching filter/ }))
}

const urlParams = () => new URLSearchParams(screen.getByTestId('url').textContent)
const retryButton = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: /^Retry dead-letter jobs/ })
const narrowButton = () => screen.queryByRole('button', { name: 'Narrow to FAILED' })

describe('BulkBar "Narrow to FAILED" (#854)', () => {
  it('unblocks the class-wide retry in one click and stays in filter scope', () => {
    renderAt(cardLink)
    expect(retryButton().disabled).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Narrow to FAILED' }))

    expect(retryButton().disabled).toBe(false)
    expect(screen.getByRole('button', { name: 'Back to checkbox selection' })).not.toBeNull()
    expect(narrowButton()).toBeNull()
  })

  it('changes only the status chips: engines, signature, generation and sort survive', () => {
    renderAt(cardLink)

    fireEvent.click(screen.getByRole('button', { name: 'Narrow to FAILED' }))

    expect(decodeSearch(urlParams())).toEqual(
      decodeSearch(encodeSearch({ ...cardLink, statuses: ['FAILED'] })),
    )
  })

  it('keeps URL params that are not search criteria', () => {
    renderAt(cardLink, '&cols=businessKey')

    fireEvent.click(screen.getByRole('button', { name: 'Narrow to FAILED' }))

    expect(urlParams().get('cols')).toBe('businessKey')
  })

  it('is not offered when the filter is FAILED alone (retry already enabled)', () => {
    renderAt({ ...cardLink, statuses: ['FAILED'] })

    expect(retryButton().disabled).toBe(false)
    expect(narrowButton()).toBeNull()
  })

  it('is not offered when there is no FAILED chip to narrow to', () => {
    renderAt({ ...cardLink, statuses: ['RETRYING'] })

    expect(retryButton().disabled).toBe(true)
    expect(narrowButton()).toBeNull()
  })

  it('is not offered when the role blocks the retry — narrowing would not help', () => {
    renderAt(cardLink, '', { role: 'VIEWER' })

    expect(retryButton().disabled).toBe(true)
    expect(narrowButton()).toBeNull()
  })

  it('still drops the filter scope on any other new search', () => {
    renderAt(cardLink)
    fireEvent.click(screen.getByRole('button', { name: 'Narrow to FAILED' }))
    expect(screen.getByRole('button', { name: 'Back to checkbox selection' })).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'another search' }))

    expect(screen.queryByRole('button', { name: 'Back to checkbox selection' })).toBeNull()
    expect(screen.getByRole('button', { name: /Select all ~12 matching filter/ })).not.toBeNull()
  })
})
