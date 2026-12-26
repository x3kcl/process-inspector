import { useRef, useState } from 'react'

/** Long enough to look back at the button and read it (#1004). */
const FEEDBACK_MS = 5000

/** Explicit copy affordance (AG Grid Community: no range selection/clipboard, ADR-002). */
export function CopyButton({
  text,
  label = 'Copy',
  confirmLabel = 'Copied ✓',
}: {
  text: string
  label?: string
  /**
   * Overrides the post-copy confirmation text (R-UXQ-06, #274). Every call site gets SOME
   * visible confirmation by default — but a call site whose copied content reflects a
   * narrower/filtered view than "everything on screen" should say so here, so the
   * confirmation itself discloses the scope instead of leaving that a silent inference
   * (e.g. "Copied · filtered to your shift ✓").
   */
  confirmLabel?: string
}) {
  const [result, setResult] = useState<'copied' | 'refused'>()
  const timer = useRef<number>(undefined)
  const show = (next: 'copied' | 'refused') => {
    window.clearTimeout(timer.current)
    setResult(next)
    timer.current = window.setTimeout(() => {
      setResult(undefined)
    }, FEEDBACK_MS)
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      show('copied')
    } catch {
      show('refused')
    }
  }
  return (
    // aria-live: the confirmation is the ONLY feedback this action gives (#274) — announce
    // the label swap to assistive tech, not just sighted users watching the button repaint.
    <button type="button" className="copy-btn" onClick={() => void copy()} aria-live="polite">
      {result === 'copied'
        ? confirmLabel
        : result === 'refused'
          ? 'Not copied: the browser refused'
          : label}
    </button>
  )
}
