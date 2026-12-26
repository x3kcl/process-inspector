// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { CopyButton } from './CopyButton'

const writeText = vi.fn<(text: string) => Promise<void>>()

beforeEach(() => {
  vi.useFakeTimers()
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const click = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button'))
    await vi.advanceTimersByTimeAsync(0)
  })
}
const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

// #1004: two testers saw no reaction from a copy button.
describe('CopyButton feedback', () => {
  it('keeps the confirmation long enough to read, then offers the copy again', async () => {
    writeText.mockResolvedValue(undefined)
    render(<CopyButton text="engine-a:1" label="copy link" />)
    await click()
    await wait(4000)
    expect(screen.getByRole('button').textContent).toBe('Copied ✓')
    await wait(2000)
    expect(screen.getByRole('button').textContent).toBe('copy link')
  })

  it('says so when the browser refuses, and a later success replaces it', async () => {
    writeText.mockRejectedValueOnce(new Error('denied')).mockResolvedValue(undefined)
    render(<CopyButton text="engine-a:1" label="copy link" />)
    await click()
    expect(screen.getByRole('button').textContent).toBe('Not copied: the browser refused')
    await click()
    expect(screen.getByRole('button').textContent).toBe('Copied ✓')
  })
})
