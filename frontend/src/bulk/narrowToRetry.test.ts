// P-16 (#854): the error-card link opens FAILED + RETRYING, and a filter-scope retry is
// blocked while RETRYING is in the filter (intersection.ts: only dead-lettered members can
// be retried). retryNarrowing says when dropping to FAILED alone would unblock it.
import { describe, expect, it } from 'vitest'
import { retryNarrowing } from './narrowToRetry'

describe('retryNarrowing (#854)', () => {
  it('narrows the error-card filter FAILED + RETRYING to FAILED', () => {
    expect(retryNarrowing(['FAILED', 'RETRYING'])).toEqual(['FAILED'])
    expect(retryNarrowing(['RETRYING', 'FAILED'])).toEqual(['FAILED'])
  })

  it('narrows any mix that holds FAILED, whatever else blocks the retry', () => {
    expect(retryNarrowing(['FAILED', 'COMPLETED'])).toEqual(['FAILED'])
    expect(retryNarrowing(['ACTIVE', 'SUSPENDED', 'FAILED', 'RETRYING'])).toEqual(['FAILED'])
  })

  it('has nothing to narrow when the filter is FAILED alone', () => {
    expect(retryNarrowing(['FAILED'])).toBeNull()
  })

  it('offers nothing when the filter has no FAILED chip to keep', () => {
    expect(retryNarrowing(['RETRYING'])).toBeNull()
    expect(retryNarrowing(['ACTIVE', 'RETRYING'])).toBeNull()
  })

  it('offers nothing without status chips', () => {
    expect(retryNarrowing(undefined)).toBeNull()
    expect(retryNarrowing([])).toBeNull()
  })
})
