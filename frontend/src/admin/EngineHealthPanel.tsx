import type { ReactNode } from 'react'
import { useEngines } from '../api/useEngines'
import { isInactiveLifecycle, lifecycleGloss } from '../lib/enginePolicy'
import { formatCount, formatDurationMs, formatSeconds } from '../lib/format'
import { glossTechnicalMessage } from '../lib/plainFailure'
import { Ts } from '../lib/Ts'

/**
 * What the health probe measures for one engine (#484), whole and in one place (#879). Reads the shared
 * engine list, which every role that may list engines can read, so it does not depend on the admin-only
 * system read. The verdict uses the advisor's own words: OK, WARN, CRIT.
 */
export function EngineHealthPanel({ engineId, nowMs }: { engineId: string; nowMs?: number }) {
  const { data, error, isPending } = useEngines()
  const engine = data?.find((candidate) => candidate.id === engineId)
  if (!isPending && error === null && engine === undefined) return null // not in the caller's list

  const reachable = engine?.reachable === true
  const lanes = engine?.jobLanes
  const rows: [string, ReactNode][] = []
  if (engine !== undefined && !isInactiveLifecycle(engine.lifecycle)) {
    if (reachable && engine.adviceLevel != null) {
      rows.push([
        'Verdict',
        <>
          <strong>{engine.adviceLevel}</strong>
          {engine.advice != null && engine.advice !== '' && ` — ${engine.advice}`}
        </>,
      ])
    }
    // The BFF sends null lanes for a degraded probe, despite the generated type.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- runtime sends null despite the type
    if (reachable && lanes !== undefined && lanes !== null) {
      rows.push(
        ['Executable jobs', formatCount(lanes.executable ?? 0)],
        ['Timer jobs', formatCount(lanes.timer ?? 0)],
        ['Suspended jobs', formatCount(lanes.suspended ?? 0)],
        ['Dead-letter jobs', formatCount(lanes.deadletter ?? 0)],
        [
          'History jobs',
          lanes.history == null ? 'not available on this engine' : formatCount(lanes.history),
        ],
        ['Oldest executable job', age(engine.oldestExecutableJobAge)],
        ['Oldest history job', age(engine.oldestHistoryJobAge)],
        ['Overdue timers', formatCount(engine.overdueTimers ?? 0)],
      )
    }
    if (engine.probeDurationMs != null) {
      rows.push(['Probe took', formatDurationMs(engine.probeDurationMs)])
    }
    rows.push([
      'Last successful probe',
      engine.lastSuccessEpochMs == null ? (
        'none since the inspector started'
      ) : (
        <Ts iso={new Date(engine.lastSuccessEpochMs).toISOString()} relative nowMs={nowMs} />
      ),
    ])
    if (engine.lastHealthCheck != null) {
      rows.push(['Last checked', <Ts iso={engine.lastHealthCheck} relative nowMs={nowMs} />])
    }
  }

  return (
    <section className="engine-health" aria-labelledby="engine-health-heading">
      <h2 id="engine-health-heading">Health</h2>
      {isPending && <p>Loading…</p>}
      {error !== null && <p role="alert">engine health unavailable — {error.message}</p>}
      {engine !== undefined && isInactiveLifecycle(engine.lifecycle) && (
        <p>{engine.lifecycle !== undefined ? lifecycleGloss(engine.lifecycle) : 'not active'}</p>
      )}
      {engine !== undefined && !isInactiveLifecycle(engine.lifecycle) && (
        <>
          {/* The raw exception text stays in the title; the visible line is the plain gloss. */}
          {!reachable && (
            <p title={engine.healthError}>
              UNREACHABLE — {glossTechnicalMessage(engine.healthError)}
            </p>
          )}
          {reachable && engine.healthError != null && (
            <p title={engine.healthError}>{glossTechnicalMessage(engine.healthError)}</p>
          )}
          <dl>
            {rows.map(([label, content]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{content}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </section>
  )
}

function age(seconds: number | undefined): string {
  return seconds == null ? 'none waiting' : formatSeconds(seconds)
}
