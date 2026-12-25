// @vitest-environment jsdom
// P-32c (#904): the lane chips of an engine card open the Jobs page narrowed to that engine
// and lane. Before, the page was reachable only by typing its URL.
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
  id: 'engine-a',
  name: 'Payments DEV',
  environment: 'dev',
  reachable: true,
  jobLanes: { executable: 1, timer: 2, suspended: 3, deadletter: 4, history: 5 },
}

function href(name: string): string | null {
  return screen.getByRole('link', { name }).getAttribute('href')
}

describe('HeaderStrip lane chips (#904)', () => {
  it('each lane chip links to the Jobs page for that engine and lane', async () => {
    await renderStrip([ENGINE])

    expect(href('executable 1')).toBe('/jobs?engine=engine-a&lane=executable')
    expect(href('timer 2')).toBe('/jobs?engine=engine-a&lane=timer')
    expect(href('suspended 3')).toBe('/jobs?engine=engine-a&lane=suspended')
    expect(href('dead-letter 4')).toBe('/jobs?engine=engine-a&lane=deadletter')
    expect(href('history 5')).toBe('/jobs?engine=engine-a&lane=history')
  })

  it('the linked chip keeps its class, its alarm class and its title', async () => {
    await renderStrip([ENGINE])

    const dlq = screen.getByRole('link', { name: 'dead-letter 4' })
    expect(dlq.className).toBe('lane lane-alarm')
    expect(dlq.getAttribute('title')).toBe('dead-letter jobs')
    expect(screen.getByRole('link', { name: 'executable 1' }).className).toBe('lane')
  })

  it('an empty dead-letter lane still links, without the alarm class', async () => {
    await renderStrip([{ ...ENGINE, jobLanes: { ...ENGINE.jobLanes, deadletter: 0 } }])

    expect(href('dead-letter 0')).toBe('/jobs?engine=engine-a&lane=deadletter')
    expect(screen.getByRole('link', { name: 'dead-letter 0' }).className).toBe('lane')
  })

  it('escapes the engine id in the link', async () => {
    await renderStrip([{ ...ENGINE, id: 'eu west&1' }])

    expect(href('dead-letter 4')).toBe('/jobs?engine=eu%20west%261&lane=deadletter')
  })

  it('"history n/a" is not a link', async () => {
    await renderStrip([{ ...ENGINE, jobLanes: { ...ENGINE.jobLanes, history: undefined } }])

    expect(screen.getByText('history n/a').closest('a')).toBeNull()
    expect(
      screen.getAllByRole('link', { name: /^(executable|timer|suspended|dead-letter|history) / }),
    ).toHaveLength(4)
  })

  it('an engine without an id keeps plain chips', async () => {
    await renderStrip([{ ...ENGINE, id: undefined }])

    expect(screen.getByText('dead-letter 4').closest('a')).toBeNull()
    expect(screen.getByText('dead-letter 4').className).toBe('lane lane-alarm')
  })
})
