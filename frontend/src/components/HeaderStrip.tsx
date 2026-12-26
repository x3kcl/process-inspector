import { useState } from 'react'
import { Link, useLocation } from 'react-router'
import type { EngineDto, ThroughputTile } from '../api/model'
import { useEngines } from '../api/useEngines'
import { isInactiveLifecycle, lifecycleGloss } from '../lib/enginePolicy'
import { formatCount, formatSeconds } from '../lib/format'
import { glossTechnicalMessage } from '../lib/plainFailure'
import { EnvBadge } from './EnvBadge'

// #959: the chip shows the lane in full words; the hover title adds the precise job kind.
const LANE_TITLES: Record<string, string> = {
  executable: 'executable async jobs',
  timer: 'timer jobs',
  suspended: 'suspended jobs',
  'dead-letter': 'dead-letter jobs',
  history: 'async history jobs',
}

// Client-side mirror of the default alarm thresholds (SPEC §4: >5 min warn) — display
// emphasis only; the authoritative per-engine thresholds live in the BFF config.
const OLDEST_EXEC_WARN_S = 300

/**
 * M1 Stage 0/1 global header: one card per engine off the shared 30s engines poll.
 * A dead engine renders as its own warning card — it never blanks the healthy ones.
 */
export function HeaderStrip() {
  const { data, error, isPending } = useEngines()
  // #690, #953: every route except home gets a one-line strip, so the page content sits
  // higher. Home keeps the full cards: lanes, throughput and the health link are read there.
  const compact = useLocation().pathname !== '/'
  return (
    <div
      className={`engine-strip${compact ? ' engine-strip-compact' : ''}`}
      role="group"
      aria-label="Engine health"
    >
      {isPending && <span className="strip-note">probing engines…</span>}
      {!isPending && error !== null && (
        <span className="strip-note strip-error" role="alert">
          engine status unavailable — {error.message}
        </span>
      )}
      {data?.map((engine, index) => (
        <EngineCard key={engine.id ?? String(index)} engine={engine} />
      ))}
    </div>
  )
}

function EngineCard({ engine }: { engine: EngineDto }) {
  const [window, setWindow] = useState<'10m' | '1h' | '24h'>('10m')
  const reachable = engine.reachable === true
  const lanes = engine.jobLanes
  const oldestAge = engine.oldestExecutableJobAge
  const overdue = engine.overdueTimers
  // W1#4 (theme T6, R-SEM-17): a non-active engine renders as a GREYED card with the
  // lifecycle reason — never silently omitted, and never as a spurious "UNREACHABLE"
  // (a disabled engine is deliberately not probed; that is policy, not an outage).
  const inactive = isInactiveLifecycle(engine.lifecycle)
  if (inactive) {
    return (
      // #118 item 3: was a plain unfocusable div despite carrying real status text
      // (lifecycle reason) — tabIndex makes it reachable, and its own text content is the
      // accessible name (no separate aria-label to keep in sync with what's rendered).
      <div className="engine-card engine-card-disabled" tabIndex={0}>
        <EnvBadge
          environment={engine.environment}
          accentColor={engine.accentColor}
          mode={engine.mode}
          lifecycle={engine.lifecycle}
        />
        <span className="engine-name">{engine.name ?? engine.id ?? 'unnamed engine'}</span>
        <span className="engine-disabled-note">
          {engine.lifecycle !== undefined ? lifecycleGloss(engine.lifecycle) : 'not active'}
        </span>
      </div>
    )
  }
  return (
    // #118 item 3: same tabIndex fix — unreachable/alarm status was previously
    // mouse-hover-only (the `title` on the unreachable span isn't keyboard/SR reachable
    // unless the card itself can receive focus first).
    <div className={`engine-card${reachable ? '' : ' engine-card-down'}`} tabIndex={0}>
      <EnvBadge
        environment={engine.environment}
        accentColor={engine.accentColor}
        mode={engine.mode}
        lifecycle={engine.lifecycle}
      />
      <span className="engine-name">{engine.name ?? engine.id ?? 'unnamed engine'}</span>
      <span className="engine-version">
        {typeof engine.engineVersion === 'string' ? `v${engine.engineVersion}` : 'v?'}
      </span>
      {/* The BFF serializes just-recovered engines with jobLanes: null for one probe cycle
          (Jackson-null vs TS-undefined) — an undefined-only guard crashed the whole SPA
          on the unreachable→healthy transition. The generated type omits null, so the
          runtime guard reads as "unnecessary" to ESLint even though it is load-bearing. */}
      {reachable &&
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- runtime sends null despite the type
        (lanes !== undefined && lanes !== null ? (
          <span className="lanes">
            <Lane
              label="executable"
              lane="executable"
              engineId={engine.id}
              value={lanes.executable}
            />
            <Lane label="timer" lane="timer" engineId={engine.id} value={lanes.timer} />
            <Lane label="suspended" lane="suspended" engineId={engine.id} value={lanes.suspended} />
            <Lane
              label="dead-letter"
              lane="deadletter"
              engineId={engine.id}
              value={lanes.deadletter}
              alarm={(lanes.deadletter ?? 0) > 0}
            />
            {lanes.history == null ? (
              <span className="lane" title="history jobs are not available on this engine">
                history n/a
              </span>
            ) : (
              <Lane label="history" lane="history" engineId={engine.id} value={lanes.history} />
            )}
            {/* W2 #7 (T9): unit token — the lane numbers count JOBS; the triage tiles
                below count INSTANCES. Never let the two read as the same family. */}
            <span className="count-unit" title="lane numbers are JOB counts, not instance counts">
              jobs
            </span>
          </span>
        ) : (
          <span className="strip-note">lanes unknown</span>
        ))}
      {!reachable && (
        // Usability round 1, Theme F: the raw exception text stays available in the
        // title — the visible line is a plain-language gloss, never a stack trace.
        <span className="engine-unreachable" title={engine.healthError}>
          ⚠ UNREACHABLE — {glossTechnicalMessage(engine.healthError)}
        </span>
      )}
      {reachable && oldestAge !== undefined && oldestAge > 0 && (
        <span className={`engine-alarm${oldestAge > OLDEST_EXEC_WARN_S ? ' alarm-warn' : ''}`}>
          oldest exec {formatSeconds(oldestAge)}
        </span>
      )}
      {reachable && overdue !== undefined && overdue > 0 && (
        <span className="engine-alarm alarm-warn">
          ⚠ {formatCount(overdue)} overdue timer{overdue === 1 ? '' : 's'}
        </span>
      )}
      {reachable && engine.adviceLevel != null && engine.adviceLevel !== 'OK' && (
        <span className="engine-alarm alarm-warn" title={engine.advice}>
          {engine.adviceLevel} — {engine.advice}
        </span>
      )}
      {reachable && engine.throughput != null && (
        <span className="strip-note">
          <select
            aria-label="Throughput window"
            value={window}
            onChange={(event) => {
              setWindow(event.target.value as '10m' | '1h' | '24h')
            }}
          >
            <option value="10m">10 min</option>
            <option value="1h">1 h</option>
            <option value="24h">24 h</option>
          </select>
          {' starts '}
          <Tile tile={startTile(engine, window)} />
          {' · finished '}
          <Tile tile={engine.throughput.finishes10m} />
          {engine.throughput.tasksCreated10m?.current != null && (
            <>
              {' · tasks '}
              <Tile tile={engine.throughput.tasksCreated10m} />
            </>
          )}
          {(engine.throughput.topDefinitionKeys ?? []).length > 0 && (
            <span
              title={
                engine.throughput.definitionKeysCapped === true
                  ? 'key list is capped at 10'
                  : undefined
              }
            >
              {' · '}
              {(engine.throughput.topDefinitionKeys ?? []).join(', ')}
              {engine.throughput.definitionKeysCapped === true ? ' (sample)' : ''}
            </span>
          )}
        </span>
      )}
      {reachable && engine.id != null && (
        <a className="engine-system-link" href={`/admin/engines/${engine.id}/system`}>
          health
        </a>
      )}
    </div>
  )
}

function startTile(engine: EngineDto, window: '10m' | '1h' | '24h'): ThroughputTile | undefined {
  if (window === '1h') return engine.throughput?.starts1h
  if (window === '24h') return engine.throughput?.starts24h
  return engine.throughput?.starts10m
}

/** "typical" is the reference the BFF computes: the median of up to seven earlier windows. */
function Tile({ tile }: { tile: ThroughputTile | undefined }) {
  if (tile?.current == null) return 'not counted yet'
  if (tile.reference == null) {
    return (
      <span title="Nothing to compare with yet: Process Inspector needs one full earlier window of this length. The typical value then appears by itself, first for the 10-minute window.">
        {formatCount(tile.current)} (no typical value yet)
      </span>
    )
  }
  return (
    <span title="median of the previous 7 windows of the same length">
      {formatCount(tile.current)} (typical {formatCount(tile.reference)})
    </span>
  )
}

/** One lane chip. It opens the Jobs page for that engine and lane (#904). */
function Lane({
  label,
  lane,
  engineId,
  value,
  alarm,
}: {
  label: string
  lane: string
  engineId: string | undefined
  value: number | undefined
  alarm?: boolean
}) {
  const className = `lane${alarm === true ? ' lane-alarm' : ''}`
  const text = `${label} ${formatCount(value ?? 0)}`
  if (engineId === undefined) {
    return (
      <span className={className} title={LANE_TITLES[label]}>
        {text}
      </span>
    )
  }
  return (
    <Link
      className={className}
      title={LANE_TITLES[label]}
      to={`/jobs?engine=${encodeURIComponent(engineId)}&lane=${lane}`}
    >
      {text}
    </Link>
  )
}
