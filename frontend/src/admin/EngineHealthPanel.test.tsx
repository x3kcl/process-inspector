// @vitest-environment jsdom
// Issue #879: the engine health the probe already measures (#484) is shown whole on the system page,
// with the advisor's own OK / WARN / CRIT words, for every role that may list engines.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EngineDto } from '../api/model'
import { EngineHealthPanel } from './EngineHealthPanel'

vi.mock('../api/useEngines', () => ({
  useEngines: vi.fn(),
}))

afterEach(() => {
  cleanup()
})

const LAST_SUCCESS = Date.parse('2026-12-25T10:00:00Z')
const NOW = LAST_SUCCESS + 120_000

const HEALTHY: EngineDto = {
  id: 'engine-a',
  name: 'Payments',
  environment: 'prod',
  reachable: true,
  engineVersion: '7.1.0',
  lastHealthCheck: '2026-12-25T10:00:00Z',
  jobLanes: { executable: 11, timer: 22, suspended: 33, deadletter: 44, history: 55 },
  oldestExecutableJobAge: 720,
  oldestHistoryJobAge: 45,
  overdueTimers: 3,
  adviceLevel: 'WARN',
  advice: 'Executable jobs are waiting longer than usual.',
  probeDurationMs: 250,
  lastSuccessEpochMs: LAST_SUCCESS,
}

async function renderPanel(engines: EngineDto[], engineId = 'engine-a') {
  const { useEngines } = await import('../api/useEngines')
  vi.mocked(useEngines).mockReturnValue({
    data: engines,
    error: null,
    isPending: false,
  } as ReturnType<typeof useEngines>)
  render(<EngineHealthPanel engineId={engineId} nowMs={NOW} />)
}

/** The value next to a label of the panel's description list. */
function value(label: string): string | null | undefined {
  return screen.getByText(label, { selector: 'dt' }).nextElementSibling?.textContent
}

describe('EngineHealthPanel (#879)', () => {
  it('shows the verdict, the advice and every measured leg of a reachable engine', async () => {
    await renderPanel([{ ...HEALTHY, id: 'other', adviceLevel: 'CRIT' }, HEALTHY])

    expect(screen.getByRole('region', { name: 'Health' })).toBeTruthy()
    expect(value('Verdict')).toBe('WARN — Executable jobs are waiting longer than usual.')
    expect(value('Executable jobs')).toBe('11')
    expect(value('Timer jobs')).toBe('22')
    expect(value('Suspended jobs')).toBe('33')
    expect(value('Dead-letter jobs')).toBe('44')
    expect(value('History jobs')).toBe('55')
    expect(value('Oldest executable job')).toBe('12m')
    expect(value('Oldest history job')).toBe('45s')
    expect(value('Overdue timers')).toBe('3')
    expect(value('Probe took')).toBe('250 ms')
    expect(value('Last successful probe')).toContain('2m ago')
    expect(screen.queryByText(/UNREACHABLE/)).toBeNull()
  })

  it.each(['OK', 'WARN', 'CRIT'])('names the level %s with the same word', async (level) => {
    await renderPanel([{ ...HEALTHY, adviceLevel: level, advice: undefined }])

    expect(value('Verdict')).toBe(level)
  })

  it('says so when a lane or an age has nothing to report', async () => {
    await renderPanel([
      {
        ...HEALTHY,
        jobLanes: { executable: 0, timer: 0, suspended: 0, deadletter: 0 },
        oldestExecutableJobAge: undefined,
        oldestHistoryJobAge: undefined,
        overdueTimers: 0,
      },
    ])

    expect(value('History jobs')).toBe('not available on this engine')
    expect(value('Oldest executable job')).toBe('none waiting')
    expect(value('Oldest history job')).toBe('none waiting')
    expect(value('Overdue timers')).toBe('0')
  })

  it('an unreachable engine shows the plain error and still its last success', async () => {
    await renderPanel([
      {
        id: 'engine-a',
        name: 'Payments',
        reachable: false,
        healthError: 'java.net.ConnectException: Connection refused',
        lastHealthCheck: '2026-12-25T10:02:00Z',
        probeDurationMs: 40,
        lastSuccessEpochMs: LAST_SUCCESS,
      },
    ])

    const down = screen.getByText(/UNREACHABLE/)
    expect(down.textContent).toBe('UNREACHABLE — the engine is not accepting connections')
    expect(down.getAttribute('title')).toBe('java.net.ConnectException: Connection refused')
    expect(value('Last successful probe')).toContain('2m ago')
    expect(value('Probe took')).toBe('40 ms')
    expect(screen.queryByText('Executable jobs')).toBeNull()
    expect(screen.queryByText('Verdict')).toBeNull()
  })

  it('an engine that never answered has no last success to show', async () => {
    await renderPanel([
      { id: 'engine-a', reachable: false, healthError: 'Connection refused', probeDurationMs: 12 },
    ])

    expect(value('Last successful probe')).toBe('none since the inspector started')
  })

  it('a reachable engine whose lane probe failed shows that error and no lane numbers', async () => {
    await renderPanel([
      {
        ...HEALTHY,
        jobLanes: undefined,
        adviceLevel: undefined,
        advice: undefined,
        healthError: 'reachable, but lane/capability probe failed: Read timed out',
      },
    ])

    expect(screen.getByText('the engine did not answer in time').getAttribute('title')).toBe(
      'reachable, but lane/capability probe failed: Read timed out',
    )
    expect(screen.queryByText('Executable jobs')).toBeNull()
    expect(value('Last successful probe')).toContain('2m ago')
  })

  it('a disabled engine shows its lifecycle reason instead of probe values', async () => {
    await renderPanel([{ id: 'engine-a', lifecycle: 'disabled', reachable: false }])

    expect(
      screen.getByText('disabled in the registry by the engine owner — not an operable target'),
    ).toBeTruthy()
    expect(screen.queryByText(/UNREACHABLE/)).toBeNull()
    expect(screen.queryByText('Last successful probe')).toBeNull()
  })

  it('renders nothing for an engine that is not in the list', async () => {
    await renderPanel([HEALTHY], 'engine-b')

    expect(screen.queryByRole('region')).toBeNull()
  })
})
