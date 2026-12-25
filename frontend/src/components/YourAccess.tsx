// P-41b (#934): the role label of the identity strip, as a disclosure button. The panel says
// what GET /api/me already told the SPA: the highest ladder role, the role on each engine, the
// two fleet grants, and what each ladder role may do (SPEC §1 "Tenant-scoped RBAC", §6).
// Presentation only: the BFF check stays the gate.
import { useEffect, useId, useRef, useState } from 'react'
import type { MeDto } from '../api/me'
import './YourAccess.css'

/** Lowest first; each role includes the ones above it. */
const LADDER: readonly (readonly [string, string])[] = [
  ['VIEWER', 'Read everything. No actions.'],
  ['RESPONDER', 'Also retry and unstick jobs and write notes. No variable edits, no token moves.'],
  ['OPERATOR', 'Also edit variables and move tokens on a single instance.'],
  ['ADMIN', 'Also the destructive actions (terminate, delete), single and in bulk.'],
]

const yesNo = (grant: boolean | undefined) => (grant === true ? 'yes' : 'no')

export function YourAccess({ me }: { me: MeDto }) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLSpanElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const panelId = useId()

  useEffect(() => {
    if (!open) return
    const onMouseDown = (event: MouseEvent) => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target) === true) return
      setOpen(false)
    }
    document.addEventListener('mousedown', onMouseDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
    }
  }, [open])

  // Jackson sends null where the generated type says undefined.
  const role = (me.role as string | null | undefined) ?? ''
  if (role === '') return null
  const engines = Object.entries(me.engineRoles ?? {}).sort(([a], [b]) => a.localeCompare(b))

  return (
    <span
      ref={rootRef}
      className="your-access"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return
        event.stopPropagation()
        setOpen(false)
        buttonRef.current?.focus()
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className="your-access-button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => {
          setOpen(!open)
        }}
      >
        <span className="visually-hidden">Your access </span>({role})
      </button>
      {open && (
        <div id={panelId} className="your-access-panel" role="region" aria-label="Your access">
          <ul>
            <li>
              Highest role: <strong>{role}</strong>
            </li>
            {engines.map(([engineId, engineRole]) => (
              <li key={engineId} className="your-access-engine">
                {engineId}: <strong>{engineRole}</strong>
              </li>
            ))}
            <li>Registry admin: {yesNo(me.registryAdmin)}</li>
            <li>Access admin: {yesNo(me.accessAdmin)}</li>
          </ul>
          <p className="your-access-note">
            A role is granted per engine. The two admin grants are separate from the roles: they
            open the Engines and Access pages and give no access to instances.
          </p>
          <dl>
            {LADDER.map(([name, may]) => (
              <div key={name} className={name === role ? 'your-access-mine' : undefined}>
                <dt>{name}</dt>
                <dd>{may}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </span>
  )
}
