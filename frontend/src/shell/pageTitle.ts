// The browser-tab title of a route (#935, WCAG 2.4.2): "<page> — Process Inspector". Derived
// from the URL alone (no payload, no request), so it is right on the first paint and several open
// instance tabs can be told apart. Business key and status would need the page's data: left out.
import { navEntries } from './navModel'

const PRODUCT = 'Process Inspector'

/** Pathname → name, for the pages without URL parameters. The nav labels are the page names. */
const STATIC: ReadonlyMap<string, string> = new Map([
  ['/', 'Triage'],
  ['/search', 'Search'],
  ['/cases/instances', 'Case instances'],
  // Every nav entry: the labels of a user who holds every grant.
  ...navEntries({
    role: 'ADMIN',
    engineRoles: { any: 'ADMIN' },
    registryAdmin: true,
    accessAdmin: true,
  }).map((entry) => [entry.to, entry.label] as const),
])

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/** The name of a page with URL parameters, or null when no route matches. */
function detailName(segments: readonly string[]): string | null {
  const [a, b, c, d] = segments.map(decode)
  const on = (what: string, engineId: string) => `${what} · ${engineId}`
  if (segments.length === 2 && a === 'incidents') return `Incident ${b}`
  if (segments.length === 3) {
    if (a === 'inspect') return on(c, b)
    if (a === 'case') return on(`Case ${c}`, b)
    if (a === 'definitions') return on(c, b)
    if (a === 'deployments') return on(`Deployment ${c}`, b)
  }
  if (segments.length === 4) {
    if (a === 'definitions' && d === 'versions') return on(`${c} versions`, b)
    if (a === 'case-definitions' && d === 'versions') return on(`${c} case versions`, b)
    if (a === 'admin' && b === 'engines' && d === 'system') return on('System', c)
  }
  return null
}

export function pageTitle(pathname: string): string {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  const name =
    STATIC.get(path) ?? detailName(path.split('/').filter((s) => s !== '')) ?? 'Page not found'
  return `${name} — ${PRODUCT}`
}
