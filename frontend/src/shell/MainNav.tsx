import { useRef, useState } from 'react'
import { NavLink, useLocation } from 'react-router'
import { useMe } from '../api/me'
import { navEntries, type NavGroup } from './navModel'
import './MainNav.css'

const GROUPS: readonly NavGroup[] = ['Operate', 'Browse', 'Admin']

/**
 * The main navigation (SPEC §4): one landmark, the entries grouped. NavLink marks the current
 * page with aria-current. A greyed entry is plain text with its reason visible — not a link and
 * not a tab stop.
 *
 * Reflow (#932): below 900 px MainNav.css hides the groups behind the Menu button; from 900 px
 * up the button is display:none and the state below has no visible effect. The menu is open only
 * for the pathname it was opened on, so any navigation closes it.
 */
export function MainNav() {
  const entries = navEntries(useMe().data)
  const { pathname } = useLocation()
  const [openOn, setOpenOn] = useState<string | null>(null)
  const open = openOn === pathname
  const menuRef = useRef<HTMLButtonElement | null>(null)
  return (
    <nav
      aria-label="Main"
      className="main-nav"
      data-open={open ? '' : undefined}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return
        setOpenOn(null)
        menuRef.current?.focus()
      }}
    >
      <button
        ref={menuRef}
        type="button"
        className="main-nav-menu"
        aria-expanded={open}
        aria-controls="main-nav-groups"
        onClick={() => {
          setOpenOn(open ? null : pathname)
        }}
      >
        Menu
      </button>
      <div id="main-nav-groups" className="main-nav-groups">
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
      </div>
    </nav>
  )
}
