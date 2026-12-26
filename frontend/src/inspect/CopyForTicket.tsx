import { useRef, useState } from 'react'
import './CopyForTicket.css'

/**
 * "Copy for ticket" (SPEC §4 Stage 2, #999): builds the text on the click, copies it, and shows it,
 * so the operator sees what goes into the ticket. When the browser refuses the clipboard the text
 * is still there to select.
 */
export function CopyForTicket({ build }: { build: () => string | Promise<string> }) {
  const button = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const [shown, setShown] = useState<{ text: string; copied: boolean }>()

  const copy = async () => {
    if (busy) return
    setBusy(true)
    const text = await build()
    let copied = true
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      copied = false
    }
    setShown({ text, copied })
    setBusy(false)
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        className="copy-btn"
        onClick={() => void copy()}
        aria-live="polite"
      >
        {busy ? 'copying…' : shown?.copied === true ? 'Copied ✓' : 'copy for ticket'}
      </button>
      {shown !== undefined && (
        <section className="ticket-preview" aria-label="Ticket text">
          <span role={shown.copied ? undefined : 'alert'}>
            {shown.copied
              ? 'Copied to the clipboard:'
              : 'Not copied: the browser refused. Select the text and copy it by hand:'}
          </span>{' '}
          <button
            type="button"
            className="copy-btn"
            onClick={() => {
              setShown(undefined)
              button.current?.focus()
            }}
          >
            Close
          </button>
          {/* Focusable: a long text scrolls inside the box. */}
          <pre tabIndex={0}>{shown.text}</pre>
        </section>
      )}
    </>
  )
}
