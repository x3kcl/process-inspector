import { useEffect, useRef } from 'react'
import type { KeyboardEvent } from 'react'
import { SHORTCUTS } from './shortcuts'
import { TUTORIALS } from './tutorials'
import './Help.css'

// The same stops ModalShell cycles over.
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * The Help dialog (#536, #933): the shortcut list and the tutorial links. Opened by "?" and by
 * the Help button in the topbar. Focus starts on Close, Tab cycles inside the card, and on close
 * focus goes back to what had it before (the Help button).
 */
export function ShortcutSheet({ onClose }: { onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement | null>(null)
  const cardRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    const card = cardRef.current
    closeRef.current?.focus()
    return () => {
      // Not when focus already went elsewhere: Ctrl+K closes the sheet AND focuses the omnibox.
      // "Still in the card" is the StrictMode re-run of this effect, "on body" the real close.
      const active = document.activeElement
      if (active === document.body || card?.contains(active) === true) previouslyFocused?.focus()
    }
  }, [])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      onClose()
      return
    }
    if (event.key === 'Tab') {
      const stops = Array.from(cardRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
      const first = stops.at(0)
      const last = stops.at(-1)
      const active = document.activeElement
      if (event.shiftKey && active === first) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first?.focus()
      }
    }
  }

  return (
    <div className="modal-backdrop" onKeyDown={onKeyDown}>
      <div
        ref={cardRef}
        className="modal-card shortcut-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
      >
        <div className="modal-header">
          <h2>Keyboard shortcuts</h2>
        </div>
        <div className="modal-body">
          <table className="shortcut-table">
            <thead>
              <tr>
                <th scope="col">Keys</th>
                <th scope="col">When</th>
                <th scope="col">Does</th>
              </tr>
            </thead>
            <tbody>
              {SHORTCUTS.map((binding) => (
                <tr key={binding.id}>
                  <td>
                    <kbd>{binding.keys}</kbd>
                  </td>
                  <td>{binding.when}</td>
                  <td>{binding.action}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3 className="help-tutorials-title">Tutorials</h3>
          <p className="help-tutorials-note">
            Step-by-step walkthroughs. They open on GitHub in a new tab.
          </p>
          <ol className="help-tutorials">
            {TUTORIALS.map((t) => (
              <li key={t.file}>
                <a href={t.href} target="_blank" rel="noopener noreferrer">
                  {t.title}
                </a>
              </li>
            ))}
          </ol>
        </div>
        <div className="modal-footer">
          <button ref={closeRef} type="button" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  )
}
