// @vitest-environment jsdom
// P-14 (#860): the shell portals to document.body, so an ancestor with a CSS transform (an AG Grid
// row) cannot clip the backdrop; and a caller that names no environment gets no "UNKNOWN" badge.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModalShell } from './ModalShell'

afterEach(cleanup)

function renderInHost(environment?: string, onClose = vi.fn()) {
  const { unmount } = render(
    <div data-testid="host">
      <ModalShell
        title="Explain this status"
        environment={environment}
        onClose={onClose}
        footer={<button type="button">Close</button>}
      >
        <p>evidence</p>
      </ModalShell>
    </div>,
  )
  return { host: screen.getByTestId('host'), dialog: screen.getByRole('dialog'), onClose, unmount }
}

describe('ModalShell portal (P-14, #860)', () => {
  it('renders the dialog outside its React parent, with the backdrop a child of body', () => {
    const { host, dialog } = renderInHost()
    expect(host.contains(dialog)).toBe(false)
    const backdrop = dialog.closest('.modal-backdrop')
    expect(backdrop?.parentElement).toBe(document.body)
  })

  it('removes the backdrop from body on unmount', () => {
    const { unmount } = renderInHost()
    unmount()
    expect(document.body.querySelector('.modal-backdrop')).toBeNull()
  })

  it('prints no UNKNOWN badge when no environment is given, and keeps the neutral band', () => {
    const { dialog } = renderInHost()
    expect(screen.queryByText('UNKNOWN')).toBeNull()
    expect(dialog.querySelector('.env-badge')).toBeNull()
    expect(dialog.classList.contains('env-band-unknown')).toBe(true)
  })

  it('keeps the badge and the band when an environment is given', () => {
    const { dialog } = renderInHost('prod')
    expect(screen.getByText('PROD').classList.contains('env-badge')).toBe(true)
    expect(dialog.classList.contains('env-band-prod')).toBe(true)
  })

  it('Escape inside the portalled dialog still closes it', () => {
    const { onClose } = renderInHost()
    fireEvent.keyDown(screen.getByRole('button', { name: 'Close' }), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('hands focus back to the opener when the portalled dialog unmounts', () => {
    function Harness({ open }: { open: boolean }) {
      return (
        <>
          <button type="button">opener</button>
          {open && (
            <ModalShell title="t" onClose={vi.fn()} footer={<button type="button">Close</button>}>
              <p>x</p>
            </ModalShell>
          )}
        </>
      )
    }
    const { rerender } = render(<Harness open={false} />)
    const opener = screen.getByRole('button', { name: 'opener' })
    opener.focus()
    rerender(<Harness open />)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }))
    rerender(<Harness open={false} />)
    expect(document.activeElement).toBe(opener)
  })
})
