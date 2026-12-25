// @vitest-environment jsdom
// P-14 follow-up (#860): portaled to document.body, a <header>/<footer> in the modal card is no
// longer inside <main>, so it becomes a page-level banner/contentinfo landmark and duplicates the
// app's own (axe: landmark-no-duplicate-banner). The card must add no landmark of its own.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ModalShell } from './ModalShell'

afterEach(cleanup)

describe('ModalShell landmarks (#860)', () => {
  it('adds no banner or contentinfo landmark to the page', () => {
    render(
      <ModalShell
        title="Delete job"
        environment="dev"
        onClose={() => {}}
        footer={<button type="button">Cancel</button>}
      >
        <p>body</p>
      </ModalShell>,
    )
    const dialog = screen.getByRole('dialog')
    expect(dialog.querySelectorAll('header, footer')).toHaveLength(0)
    expect(screen.getByRole('heading', { name: 'Delete job' })).toBeTruthy()
    expect(dialog.querySelector('.modal-header')?.textContent).toBe('DEVDelete job')
    expect(dialog.querySelector('.modal-footer')?.textContent).toBe('Cancel')
  })
})
