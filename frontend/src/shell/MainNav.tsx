import { NavLink } from 'react-router'
import { useMe } from '../api/me'
import { navEntries, type NavGroup } from './navModel'
import './MainNav.css'

const GROUPS: readonly NavGroup[] = ['Operate', 'Browse', 'Admin']

/**
 * The main navigation (SPEC §4): one landmark, the entries grouped. NavLink marks the current
 * page with aria-current. A greyed entry is plain text with its reason visible — not a link and
 * not a tab stop.
 */
export function MainNav() {
  const entries = navEntries(useMe().data)
  return (
    <nav aria-label="Main" className="main-nav">
      {GROUPS.map((group) => {
        const inGroup = entries.filter((e) => e.group === group)
        if (inGroup.length === 0) return null
        return (
          <div key={group} role="group" aria-label={group} className="main-nav-group">
            <span className="main-nav-group-label" aria-hidden="true">
              {group}
            </span>
            <ul>
              {inGroup.map((e) => (
                <li key={e.to}>
                  {e.disabledReason === undefined ? (
                    <NavLink to={e.to} className="topbar-link">
                      {e.label}
                    </NavLink>
                  ) : (
                    <span className="main-nav-disabled" aria-disabled="true">
                      <span className="main-nav-disabled-label">{e.label}</span>{' '}
                      <span className="main-nav-reason">{e.disabledReason}</span>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )
      })}
    </nav>
  )
}
