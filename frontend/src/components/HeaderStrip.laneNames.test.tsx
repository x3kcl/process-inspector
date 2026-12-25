// @vitest-environment jsdom
// P-45b (#959): the lane chips spell their lane out. 'exec', 'susp', 'DLQ' and 'hist' were
// readable only through a hover title; a first-time viewer could not tell what they count.
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EngineDto } from '../api/model'
import { useEngines } from '../api/useEngines'
import { HeaderStrip } from './HeaderStrip'

vi.mock('../api/useEngines', () => ({
  useEngines: vi.fn(),
}))

afterEach(() => {
  cleanup()
})

const ENGINE: EngineDto = {
  id: 'engine-a',
  name: 'Payments DEV',
  environment: 'dev',
  reachable: true,
  jobLanes: { executable: 1, timer: 2, suspended: 3, deadletter: 4, history: 5 },
}

function renderStrip(engine: EngineDto): void {
  vi.mocked(useEngines).mockReturnValue({
    data: [engine],
    error: null,
    isPending: false,
  } as ReturnType<typeof useEngines>)
  render(
    <MemoryRouter>
      <HeaderStrip />
    </MemoryRouter>,
  )
}

describe('HeaderStrip lane names (#959)', () => {
  it('names every lane chip in full words, in lane order', () => {
    renderStrip(ENGINE)

    const chips = [...document.querySelectorAll('.lane')].map((chip) => chip.textContent)
    expect(chips).toEqual(['executable 1', 'timer 2', 'suspended 3', 'dead-letter 4', 'history 5'])
    expect(screen.getAllByRole('link', { name: /^[a-z-]+ \d$/ })).toHaveLength(5)
  })

  it('says "history n/a" on an engine without a history-job lane', () => {
    renderStrip({ ...ENGINE, jobLanes: { ...ENGINE.jobLanes, history: undefined } })

    const chips = [...document.querySelectorAll('.lane')].map((chip) => chip.textContent)
    expect(chips).toEqual([
      'executable 1',
      'timer 2',
      'suspended 3',
      'dead-letter 4',
      'history n/a',
    ])
  })

  it('keeps the precise hover title of each lane', () => {
    renderStrip(ENGINE)

    const titles = [...document.querySelectorAll('.lane')].map((chip) => chip.getAttribute('title'))
    expect(titles).toEqual([
      'executable async jobs',
      'timer jobs',
      'suspended jobs',
      'dead-letter jobs',
      'async history jobs',
    ])
  })
})
