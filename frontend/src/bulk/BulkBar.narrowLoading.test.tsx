// @vitest-environment jsdom
// P-16 (#854) as SearchPage drives the bar: while a new search loads, `criteria` is null
// (SearchPage passes the request only once it has data). The filter scope must survive
// that gap for the "Narrow to FAILED" search — and for no other search.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { MemoryRouter, useSearchParams } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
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

/** Like SearchPage: the bar sees null from a URL change until that search has loaded. */
function Harness() {
  const [params, setParams] = useSearchParams()
  const url = params.toString()
  const [loadedUrl, setLoadedUrl] = useState(url)
  const [abandoned, setAbandoned] = useState(false)
  // The operator moves on before the pending search answers.
  useEffect(() => {
    if (abandoned) setParams(OTHER_SEARCH)
  }, [abandoned, setParams])
  return (
    <>
      <BulkBar
        selected={[]}
        failedEngines={[]}
        truncated={false}
        onSubmitted={vi.fn()}
        criteria={loadedUrl === url ? decodeSearch(params) : null}
        matchTotal={12}
        visibleCount={12}
        engines={[{ id: 'engine-a' }, { id: 'engine-b' }]}
        me={undefined}
      />
      <button
        type="button"
        onClick={() => {
          setLoadedUrl(url)
        }}
      >
        search loaded
      </button>
      <button
        type="button"
        onClick={() => {
          setAbandoned(true)
        }}
      >
        another search
      </button>
    </>
  )
}

function renderNarrowed() {
  render(
    <MemoryRouter initialEntries={[`/search?${encodeSearch(cardLink).toString()}`]}>
      <Harness />
    </MemoryRouter>,
  )
  fireEvent.click(screen.getByRole('button', { name: /Select all ~12 matching filter/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Narrow to FAILED' }))
}

const load = () => {
  act(() => {
    fireEvent.click(screen.getByRole('button', { name: 'search loaded' }))
  })
}
const selectAll = () => screen.queryByRole('button', { name: /Select all ~12 matching filter/ })
const backToCheckboxes = () => screen.queryByRole('button', { name: 'Back to checkbox selection' })

describe('BulkBar filter scope across the loading gap of a narrowed search (#854)', () => {
  it('is still in filter scope, retry enabled, once the narrowed search has loaded', () => {
    renderNarrowed()
    // Loading: no criteria, so no filter bar to show yet.
    expect(backToCheckboxes()).toBeNull()

    load()

    expect(backToCheckboxes()).not.toBeNull()
    expect(selectAll()).toBeNull()
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: /^Retry dead-letter jobs/ }).disabled,
    ).toBe(false)
    expect(screen.queryByRole('button', { name: 'Narrow to FAILED' })).toBeNull()
  })

  it('drops the filter scope when a different search loads instead of the narrowed one', () => {
    renderNarrowed()

    fireEvent.click(screen.getByRole('button', { name: 'another search' }))
    load()

    expect(backToCheckboxes()).toBeNull()
    expect(selectAll()).not.toBeNull()
  })
})
