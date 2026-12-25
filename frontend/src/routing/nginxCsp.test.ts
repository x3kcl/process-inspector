// P-93b (#941): the SPA document's Content-Security-Policy comes from nginx.conf, not from the
// BFF. Pins that every header line carries the same policy, that scripts load from 'self' only
// (no 'unsafe-inline', no 'unsafe-eval'), and that style-src keeps 'unsafe-inline' (AG Grid,
// bpmn-js and CodeMirror inject style elements). e2e/csp.spec.ts proves the app runs under it.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const CONF = readFileSync(new URL('../../nginx.conf', import.meta.url), 'utf8')
const POLICIES = [
  ...CONF.matchAll(/^\s*add_header Content-Security-Policy "([^"]+)" always;$/gm),
].map((match) => match[1])

/** The source tokens of one directive, without the directive name. */
function sources(policy: string, directive: string): string[] | undefined {
  const found = policy
    .split(';')
    .map((part) => part.trim().split(/\s+/))
    .find(([name]) => name === directive)
  return found?.slice(1)
}

describe('nginx.conf Content-Security-Policy', () => {
  it('is sent by both locations that serve the SPA document, with one policy', () => {
    expect(POLICIES).toHaveLength(2)
    expect(new Set(POLICIES).size).toBe(1)
  })

  it("loads scripts from 'self' only", () => {
    expect(POLICIES.map((policy) => sources(policy, 'script-src'))).toEqual([
      ["'self'"],
      ["'self'"],
    ])
  })

  it("keeps 'unsafe-inline' for styles", () => {
    expect(POLICIES.map((policy) => sources(policy, 'style-src'))).toEqual([
      ["'self'", "'unsafe-inline'"],
      ["'self'", "'unsafe-inline'"],
    ])
  })
})
