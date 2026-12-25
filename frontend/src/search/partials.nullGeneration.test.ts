// P-15 (#855): the BFF sent `signatureGeneration: null` on every ordinary search (JSON null,
// not an absent key). zeroState read "present" as "stale signature link", so a plain confirmed
// zero showed the retired-fingerprint empty state. A wire null is the same as absent.
import { describe, expect, it } from 'vitest'
import type { SearchResponse } from '../api/model'
import { zeroState } from './partials'

const notice = {
  current: false,
  requestedAlgoVersion: 1,
  currentAlgoVersion: 2,
  reason: 'This link was built with error-signature generation v1 …',
}

/** The response as the wire sends it: the generated type has no null, the JSON does. */
function wire(partial: Record<string, unknown>): SearchResponse {
  return { rows: [], perEngine: { a: { ok: true, fetched: 0, total: 0 } }, ...partial }
}

describe('zeroState with a wire-null signatureGeneration (#855)', () => {
  it('is a true zero when every engine answered and signatureGeneration is null', () => {
    expect(zeroState(wire({ signatureGeneration: null }))).toBe('true-zero')
  })

  it('is a true zero when the key is absent', () => {
    expect(zeroState(wire({}))).toBe('true-zero')
  })

  it('still reports the stale generation when the notice object is present', () => {
    expect(zeroState(wire({ signatureGeneration: notice }))).toBe('stale-signature-generation')
  })

  it('lets a down engine outrank both a null and a present notice', () => {
    const perEngine = { a: { ok: false, error: 'down' }, b: { ok: true, fetched: 0, total: 0 } }

    expect(zeroState(wire({ perEngine, signatureGeneration: null }))).toBe(
      'zero-under-partial-coverage',
    )
    expect(zeroState(wire({ perEngine, signatureGeneration: notice }))).toBe(
      'zero-under-partial-coverage',
    )
  })

  it('stays null while rows exist, null notice or not', () => {
    expect(
      zeroState(wire({ rows: [{ compositeId: 'a:1' }], signatureGeneration: null })),
    ).toBeNull()
  })
})
