// @vitest-environment jsdom
// Issue #879: the throughput reference on the strip is labelled in plain words ("typical"), with the
// definition one hover away, and the per-engine link names what it opens.
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EngineDto } from '../api/model'
import { HeaderStrip } from './HeaderStrip'

vi.mock('../api/useEngines', () => ({
  useEngines: vi.fn(),
}))

afterEach(() => {
  cleanup()
})

async function renderStrip(engines: EngineDto[]) {
  const { useEngines } = await import('../api/useEngines')
  vi.mocked(useEngines).mockReturnValue({
    data: engines,
    error: null,
    isPending: false,
  } as ReturnType<typeof useEngines>)
  render(
    <MemoryRouter>
      <HeaderStrip />
    </MemoryRouter>,
  )
}

const ENGINE: EngineDto = {
  id: 'eng1',
  name: 'Payments DEV',
  environment: 'dev',
  reachable: true,
  throughput: {
    starts10m: { current: 12, reference: 6 },
    finishes10m: { current: 7 },
    tasksCreated10m: { current: 4, reference: 5 },
  },
}

describe('HeaderStrip throughput label (#879)', () => {
  it('a tile with a reference reads "<current> (typical <reference>)" and never "vs ref"', async () => {
    await renderStrip([ENGINE])

    const card = screen.getByText('Payments DEV').closest('.engine-card')
    expect(card?.textContent).toContain('starts 12 (typical 6)')
    expect(card?.textContent).toContain('tasks 4 (typical 5)')
    expect(card?.textContent).not.toContain('vs ref')
  })

  it('explains what "typical" is on hover', async () => {
    await renderStrip([ENGINE])

    const explained = screen.getAllByTitle('median of the previous 7 windows of the same length')
    expect(explained.map((node) => node.textContent)).toEqual(['12 (typical 6)', '4 (typical 5)'])
  })

  it('a tile without a reference says that the comparison is missing, and when it comes (#996)', async () => {
    await renderStrip([ENGINE])

    const tile = screen.getByText('7 (no typical value yet)')
    expect(tile.getAttribute('title')).toContain('one full earlier window')
    expect(tile.closest('.engine-card')?.textContent).not.toContain('no history')
  })

  it('a tile without any sample says that nothing was counted yet (#996)', async () => {
    await renderStrip([{ ...ENGINE, throughput: { starts10m: {}, finishes10m: { current: 0 } } }])

    const card = screen.getByText('Payments DEV').closest('.engine-card')
    expect(card?.textContent).toContain('starts not counted yet')
    expect(card?.textContent).toContain('finished 0 (no typical value yet)')
  })

  it('the per-engine link is named "health" and opens the system page', async () => {
    await renderStrip([ENGINE])

    const link = screen.getByRole('link', { name: 'health' })
    expect(link.getAttribute('href')).toBe('/admin/engines/eng1/system')
    expect(screen.queryByRole('link', { name: 'system' })).toBeNull()
  })
})
