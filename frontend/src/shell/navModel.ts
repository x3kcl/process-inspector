import type { MeDto } from '../api/me'
import { hasAdminOnly } from './NoAccess'

export type NavGroup = 'Operate' | 'Browse' | 'Admin'
type Grant = 'ADMIN' | 'REGISTRY_ADMIN' | 'ACCESS_ADMIN'

interface NavEntryDef {
  group: NavGroup
  label: string
  to: string
  /** The role or fleet grant the BFF asks for; absent = any signed-in role (VIEWER floor). */
  needs?: Grant
}

export interface NavEntry extends NavEntryDef {
  /** Set when the user may not open the entry: shown greyed with this text, never hidden. */
  disabledReason?: string
}

/** The main navigation, in display order. A new page adds one line here. */
const ENTRIES: readonly NavEntryDef[] = [
  { group: 'Operate', label: 'Ops log', to: '/audit' },
  { group: 'Operate', label: 'Find tasks', to: '/tasks' },
  { group: 'Operate', label: 'Task browser', to: '/task-browser' },
  { group: 'Operate', label: 'Jobs', to: '/jobs' },
  { group: 'Operate', label: 'Incidents', to: '/incidents' },
  { group: 'Browse', label: 'Definitions', to: '/definitions' },
  { group: 'Browse', label: 'Deployments', to: '/deployments' },
  { group: 'Browse', label: 'Cases', to: '/cases' },
  { group: 'Admin', label: 'Housekeeping', to: '/admin/housekeeping', needs: 'ADMIN' },
  { group: 'Admin', label: 'Engines', to: '/admin/engines', needs: 'REGISTRY_ADMIN' },
  { group: 'Admin', label: 'Access', to: '/admin/access', needs: 'ACCESS_ADMIN' },
  { group: 'Admin', label: 'Demand check', to: '/admin/remediation-demand', needs: 'ADMIN' },
]

function holds(me: MeDto | undefined, grant: Grant): boolean {
  if (grant === 'ADMIN') return me?.role === 'ADMIN'
  return grant === 'REGISTRY_ADMIN' ? me?.registryAdmin === true : me?.accessAdmin === true
}

/**
 * The entries this user sees. Greyed-never-hidden (R-UXQ): an entry the user may not open stays,
 * with `disabledReason`. The one exception is the admin-only shell (#771), which offers only the
 * fleet-grant pages the user holds.
 */
export function navEntries(me: MeDto | undefined): NavEntry[] {
  if (hasAdminOnly(me)) {
    return ENTRIES.filter((e) => e.needs !== undefined && e.needs !== 'ADMIN' && holds(me, e.needs))
  }
  return ENTRIES.map((e) =>
    e.needs === undefined || holds(me, e.needs) ? e : { ...e, disabledReason: `needs ${e.needs}` },
  )
}
