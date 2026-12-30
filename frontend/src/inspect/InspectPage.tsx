import { Suspense, lazy, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ComponentType, LazyExoticComponent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useParams, useSearchParams } from 'react-router'
import { ApiError } from '../api/client'
import type { InstanceDetail } from '../api/model'
import { useEngines } from '../api/useEngines'
import { ActionHint } from '../components/ActionHint'
import { CopyButton } from '../components/CopyButton'
import { EnvBadge } from '../components/EnvBadge'
import { StatusChip } from '../components/StatusChip'
import { formatSeconds } from '../lib/format'
import { Ts } from '../lib/Ts'
import { CopyForTicket } from './CopyForTicket'
import { DetailTabBar } from './DetailTabBar'
import { DiagramCanvas } from './DiagramCanvas'
import { SuspendedBy } from './SuspendedBy'
import { Breadcrumbs } from '../shell/Breadcrumbs'
import { inspectCrumbs } from '../shell/breadcrumbs'
import { restoreRouteFocus } from '../shell/routeFocus'
import { instanceLoadFailureCopy } from './loadFailure'
import type { DivergenceMarkerSet } from './comparison/diffFormat'
import { SiblingAlternatives } from './comparison/SiblingAlternatives'
import { InstanceActions } from './InstanceActions'
import { RetryFailedJob } from './RetryFailedJob'
import type { TabId } from './tabs'
import { DEFAULT_TAB, TAB_LABELS, isTabId } from './tabs'
import { buildErrorTicketText, buildTicketText, distinctRootCause } from './ticket'
import {
  useInstanceDiagram,
  useInstanceTasks,
  useInstanceTimeline,
  useInstanceVitals,
  useNearestSibling,
  readTicketHistory,
} from './useInstanceQueries'
import { describeWaits } from './waitingOn'
import { childLinks } from './diagram/drilldown'
import { useExecutionOverlay } from './diagram/useExecutionOverlay'

// Every tab is its own chunk AND mounts (= fetches) only when opened — IBM's slow-detail
// lesson (SPEC §4). bpmn-js ships with the page chunk; its data still loads lazily.
const TAB_COMPONENTS: Record<TabId, LazyExoticComponent<ComponentType<TabProps>>> = {
  variables: lazy(() => import('./tabs/VariablesTab')),
  'errors-jobs': lazy(() => import('./tabs/ErrorsJobsTab')),
  tasks: lazy(() => import('./tabs/TasksTab')),
  participants: lazy(() => import('./tabs/ParticipantsTab')),
  executions: lazy(() => import('./tabs/ExecutionsTab')),
  decisions: lazy(() => import('./tabs/DecisionsTab')),
  hierarchy: lazy(() => import('./tabs/HierarchyTab')),
  timeline: lazy(() => import('./tabs/TimelineTab')),
  comparison: lazy(() => import('./comparison/ComparisonTab')),
  audit: lazy(() => import('./tabs/AuditTab')),
}

export interface TabProps {
  engineId: string
  instanceId: string
  /** Diagram↔tab selection sync (SPEC §4): the activity selected on the canvas. */
  selectedActivityId?: string
  /** Tabs report a selection back ("show on diagram") through this. */
  onShowOnDiagram?: (activityId: string) => void
  /**
   * Sibling-diff (SPEC §5.2, Option B): the Compare tab reports its path divergence up so the
   * single top diagram renders the ▲/△ overlay. undefined clears it. Ignored by other tabs.
   */
  onDivergence?: (markers: DivergenceMarkerSet | undefined) => void
  /** The instance's derived status, once the vitals are loaded. Read by the Compare tab only. */
  subjectStatus?: string
  /**
   * #237 skip-to-retry: true while the page-local skip control has requested that the
   * Errors & Jobs tab hand focus to the first dead-letter action once its lane data is
   * rendered. Consumed only by ErrorsJobsTab; every other tab ignores it.
   */
  focusDeadLetterAction?: boolean
  /** ErrorsJobsTab reports the pending focus request as handled (or moot) through this. */
  onDeadLetterActionFocused?: () => void
}

/**
 * Stage 2 (SPEC §4): the full-page, deep-linkable instance route. Vitals header without a
 * click, diagram first (top half), lazy tabs below. Tab state lives in ?tab= so a pasted
 * link reopens the exact view.
 */
export function InspectPage() {
  const { engineId = '', instanceId = '' } = useParams()
  const [params, setParams] = useSearchParams()
  const engines = useEngines()
  const vitals = useInstanceVitals(engineId, instanceId)
  const queryClient = useQueryClient()

  const rawTab = params.get('tab') ?? ''
  const tab: TabId = isTabId(rawTab) ? rawTab : DEFAULT_TAB
  const selectTab = (next: TabId) => {
    const nextParams = new URLSearchParams(params)
    if (next === DEFAULT_TAB) nextParams.delete('tab')
    else nextParams.set('tab', next)
    setParams(nextParams, { replace: true })
  }

  const engine = useMemo(
    () => (engines.data ?? []).find((candidate) => candidate.id === engineId),
    [engines.data, engineId],
  )
  const compositeId = `${engineId}:${instanceId}`
  const deepLink = typeof window !== 'undefined' ? window.location.href : compositeId

  // Diagram↔tab selection sync (SPEC §4): one shared selection, driven from both sides.
  const [selectedActivityId, setSelectedActivityId] = useState<string>()
  const [revealRequest, setRevealRequest] = useState(0)
  // Collapsible diagram: on a small process the fixed-height canvas starves the tab section
  // below it, so the operator can fold the diagram away and hand the full height to the tabs.
  // The choice is sticky across instances (one preference for the whole detail view).
  const [diagramCollapsed, setDiagramCollapsed] = useState(readDiagramCollapsed)
  const toggleDiagram = useCallback(() => {
    setDiagramCollapsed((collapsed) => {
      const next = !collapsed
      writeDiagramCollapsed(next)
      return next
    })
  }, [])
  const diagramSectionRef = useRef<HTMLElement | null>(null)
  const onDiagramSelect = useCallback(
    (activityId: string, isDeadLetter: boolean) => {
      setSelectedActivityId(activityId)
      // A dead-letter node click jumps straight to its evidence in Errors & Jobs.
      if (isDeadLetter) selectTab('errors-jobs')
    },
    // selectTab is recreated per render but only closes over stable router state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [params],
  )
  const onShowOnDiagram = useCallback((activityId: string) => {
    setSelectedActivityId(activityId)
    setRevealRequest((request) => request + 1)
    // "Show on diagram" only makes sense with the diagram visible — unfold it first.
    setDiagramCollapsed(false)
    writeDiagramCollapsed(false)
  }, [])
  // An effect, so it runs after the job row's own scroll-to-selected, which would cancel it.
  useEffect(() => {
    if (revealRequest === 0) return
    diagramSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [revealRequest])

  // Sibling-diff (SPEC §5.2, Option B): the Compare tab reports its path divergence UP so the
  // single always-on diagram carries the ▲/△ overlay — no second bpmn canvas. Cleared on the
  // tab's unmount, so leaving Compare reverts the diagram to its plain instance markers.
  const [divergence, setDivergence] = useState<DivergenceMarkerSet>()

  // #237 skip-to-retry: the page-local skip control below arms this; ErrorsJobsTab consumes
  // it (focuses the first dead-letter action once its lane data is on screen) and clears it.
  const [retryFocusPending, setRetryFocusPending] = useState(false)
  const onDeadLetterActionFocused = useCallback(() => {
    setRetryFocusPending(false)
  }, [])
  const deadLetterCount = vitals.data?.whyStuck?.deadLetterJobs ?? 0

  const ActiveTab = TAB_COMPONENTS[tab]

  return (
    <div className="inspect">
      <h2 className="visually-hidden">Instance detail</h2>
      {/* #237: a page-local skip control, same convention as the shell's #168 skip-link
          (off-screen until focused). Rendered ONLY when the instance actually has dead-letter
          evidence, as the page's FIRST focusable element: one Tab + Enter jumps a keyboard
          user past the vitals-header action gauntlet, the diagram toggle and the tablist,
          straight to the failed job's Retry action in the Errors & Jobs tab. */}
      {deadLetterCount > 0 && (
        <SkipToRetryControl
          deadLetterCount={deadLetterCount}
          onActivate={() => {
            selectTab('errors-jobs')
            setRetryFocusPending(true)
          }}
        />
      )}
      <Breadcrumbs
        segments={inspectCrumbs({
          engineId,
          engineName: engine?.name,
          definitionKey: vitals.data?.definitionKey,
          definitionVersion: vitals.data?.definitionVersion,
          instanceId,
        })}
      />
      <header className="vitals">
        <div className="vitals-identity">
          <EnvBadge
            environment={engine?.environment}
            accentColor={engine?.accentColor}
            mode={engine?.mode}
            lifecycle={engine?.lifecycle}
          />
          <span className="engine-name">{engine?.name ?? engineId}</span>
          <code className="composite-id">{compositeId}</code>
          <CopyButton text={compositeId} label="copy ID" />
          <CopyButton text={deepLink} label="copy link" />
          {vitals.data !== undefined && (
            <CopyForTicket
              key={compositeId}
              build={async () =>
                buildTicketText(
                  vitals.data,
                  compositeId,
                  deepLink,
                  await readTicketHistory(queryClient, engineId, instanceId),
                )
              }
            />
          )}
          {vitals.isError && (
            // W1#6 (R-AUD-04): the errored page still yields a support-ready ticket — the
            // error sentence carries the quotable request ID (appended by ApiError).
            <CopyForTicket
              key={compositeId}
              build={() => buildErrorTicketText(compositeId, vitals.error.message, deepLink)}
            />
          )}
          {vitals.data?.telemetryUrl !== undefined && (
            <a
              className="open-logs"
              href={vitals.data.telemetryUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              open logs ↗
            </a>
          )}
          {vitals.data?.traceUrl !== undefined && (
            <a
              className="open-logs"
              href={vitals.data.traceUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              open traces ↗
            </a>
          )}
        </div>
        {engines.isSuccess && engine === undefined && (
          <div className="error-banner" role="alert">
            Unknown engine “{engineId}” — this link may come from an engine that is no longer
            registered.
          </div>
        )}
        {/* #248: a DISABLED engine is registered, not gone — the registry still resolves it
            for reads, so this page's history/audit render normally. Say exactly that, instead
            of ever letting the disabled case fall through to "Unknown engine"/not-found copy
            that would contradict the fully-rendered Audit & Notes tab below. */}
        {engine?.lifecycle === 'disabled' && (
          <div className="banner banner-info" role="status">
            Engine “{engine.name ?? engineId}” is disabled in the registry — disabled, not removed.
            Its instances stay readable here, but it is excluded from search and takes no actions
            until an administrator re-enables it.
          </div>
        )}
        {vitals.isPending && <p className="zero-state">Loading instance vitals…</p>}
        {/* #212: a 404 from an unregistered engineId and a 404 from a real engine that
            genuinely has no such instance are BOTH plain HTTP 404s to instanceLoadFailureCopy
            (it only sees the status code), so its "The engine answered — confirmed not-found"
            framing was rendering directly alongside the "Unknown engine" banner above — two
            contradictory claims about the same request in one screen. The registry-level case
            is already fully explained by that banner; suppress the second, instance-existence-
            specific one only then (an engine we DON'T yet know about — engines.isPending/
            isError — still shows it, same as before). */}
        {vitals.isError && !(engines.isSuccess && engine === undefined) && (
          // W2 #4 (T12): coverage-parameterized honesty — definitive when the engine
          // answered (404), hedged ONLY when it did not; never both at once.
          <div className="error-banner" role="alert">
            {vitals.error.message} —{' '}
            {instanceLoadFailureCopy(
              vitals.error instanceof ApiError ? vitals.error.status : undefined,
            )}
          </div>
        )}
        {vitals.data !== undefined && (
          <VitalsBody
            engineId={engineId}
            instanceId={instanceId}
            vitals={vitals.data}
            onCompare={() => {
              selectTab('comparison')
            }}
            onOpenJobs={() => {
              selectTab('errors-jobs')
            }}
            onShowOnDiagram={onShowOnDiagram}
          />
        )}
        {vitals.data !== undefined && (
          <InstanceActions
            engineId={engineId}
            instanceId={instanceId}
            vitals={vitals.data}
            engine={engine}
            selectedActivityId={selectedActivityId}
          />
        )}
      </header>

      <section
        className={`diagram-slot${diagramCollapsed ? ' diagram-collapsed' : ''}`}
        aria-label="Process diagram"
        ref={diagramSectionRef}
      >
        <div className="diagram-slot-bar">
          <button
            type="button"
            className="diagram-toggle"
            aria-expanded={!diagramCollapsed}
            onClick={toggleDiagram}
          >
            <span aria-hidden="true">{diagramCollapsed ? '▸' : '▾'}</span>
            {diagramCollapsed ? 'Show diagram' : 'Hide diagram'}
          </button>
        </div>
        {!diagramCollapsed && (
          <DiagramSlot
            engineId={engineId}
            instanceId={instanceId}
            selectedActivityId={selectedActivityId}
            revealRequest={revealRequest}
            onSelect={onDiagramSelect}
            divergence={divergence}
          />
        )}
      </section>

      {/* R-UXQ-02: APG tablist with arrow-key roving focus, extracted for direct
          keyboard-event testing. */}
      <DetailTabBar active={tab} onSelect={selectTab} />

      {/* tabIndex 0 (APG tabs): a panel that scrolls but holds no focusable control (an ended
          instance's empty job lanes) must still be keyboard-reachable — axe
          scrollable-region-focusable, found by the real-stack e2e smoke (#466). */}
      <section className="tab-body" role="tabpanel" aria-label={TAB_LABELS[tab]} tabIndex={0}>
        <Suspense fallback={<div className="zero-state">Loading {TAB_LABELS[tab]}…</div>}>
          <ActiveTab
            engineId={engineId}
            instanceId={instanceId}
            selectedActivityId={selectedActivityId}
            onShowOnDiagram={onShowOnDiagram}
            onDivergence={setDivergence}
            subjectStatus={vitals.data?.status}
            focusDeadLetterAction={retryFocusPending && tab === 'errors-jobs'}
            onDeadLetterActionFocused={onDeadLetterActionFocused}
          />
        </Suspense>
      </section>
    </div>
  )
}

/**
 * The #237 skip-to-retry control. A <button>, not an <a href="#…">: activating it switches
 * the tab AND arms a focus hand-off — an in-page command, not a fragment jump. Extracted so
 * it can guard its own unmount: a background vitals refetch can clear the dead-letter
 * evidence and remove this control WHILE it holds focus, and the browser's default for a
 * focused node leaving the DOM is to drop focus to <body> silently (#168's hazard class).
 * blur never fires on removal, so an onFocus/onBlur-tracked flag is checked in the unmount
 * cleanup and focus is handed back to the route heading via the shared restoreRouteFocus
 * (which itself refuses to act if focus survived somewhere real).
 */
function SkipToRetryControl({
  deadLetterCount,
  onActivate,
}: {
  deadLetterCount: number
  onActivate: () => void
}) {
  const heldFocus = useRef(false)
  useEffect(
    () => () => {
      if (heldFocus.current) restoreRouteFocus()
    },
    [],
  )
  return (
    <button
      type="button"
      className="skip-link"
      // skipToRetry's never-steal-focus guard recognises the command's source by this
      // attribute (= skipToRetry.DATA_SKIP_SOURCE; the InspectPage test pins the pairing).
      data-skip-to-retry-source="true"
      onFocus={() => {
        heldFocus.current = true
      }}
      onBlur={() => {
        heldFocus.current = false
      }}
      onClick={onActivate}
    >
      Skip to failed job — retry ({deadLetterCount} dead-letter)
    </button>
  )
}

const DIAGRAM_COLLAPSED_KEY = 'inspect.diagramCollapsed'

/** Sticky diagram fold state — best-effort; a locked-down localStorage just means no memory. */
function readDiagramCollapsed(): boolean {
  try {
    return localStorage.getItem(DIAGRAM_COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}
function writeDiagramCollapsed(collapsed: boolean): void {
  try {
    if (collapsed) localStorage.setItem(DIAGRAM_COLLAPSED_KEY, '1')
    else localStorage.removeItem(DIAGRAM_COLLAPSED_KEY)
  } catch {
    // No persistence available (private mode / quota) — the in-memory state still works.
  }
}

/** Everything the operator sees WITHOUT a tab or a click (SPEC §4). */
function VitalsBody({
  engineId,
  instanceId,
  vitals,
  onCompare,
  onOpenJobs,
  onShowOnDiagram,
}: {
  engineId: string
  instanceId: string
  vitals: InstanceDetail
  onCompare: () => void
  onOpenJobs: () => void
  onShowOnDiagram: (activityId: string) => void
}) {
  const definition =
    vitals.definitionName ?? vitals.definitionKey ?? vitals.processDefinitionId ?? '(unknown)'
  // #872: an ACTIVE instance gets ONE "Waiting on" line (what, who holds it, since when) in
  // place of the bare name list and the wait chips; every other status keeps both as they were.
  const active = vitals.status === 'ACTIVE'
  const currentActivities = vitals.currentActivities ?? []
  // The holder of a user task lives in the Tasks segment: fetched here only when a user task
  // is current (one call per page, shared with the Tasks tab's cache), never awaited.
  const tasks = useInstanceTasks(
    engineId,
    instanceId,
    active && currentActivities.some((activity) => activity.activityType === 'userTask'),
  )
  // The page renders each line's time with the live `Ts`, so the plain-text age is unused here.
  const waits = active ? describeWaits(vitals, tasks.data?.tasks, Date.now()) : []
  return (
    <>
      <div className="vitals-grid">
        <span className="vital">
          <span className="vital-label">Definition</span>
          {definition}
          {vitals.definitionVersion !== undefined && (
            <span className="version-chip" title={vitals.processDefinitionId}>
              v{vitals.definitionVersion}
            </span>
          )}
        </span>
        <span className="vital">
          <span className="vital-label">Status</span>
          <StatusChip
            status={vitals.status}
            flags={vitals.flags}
            terminationReason={vitals.terminationReason}
            engineId={vitals.engineId}
            instanceId={vitals.processInstanceId}
          />
        </span>
        <span className="vital">
          <span className="vital-label">Business key</span>
          {vitals.businessKey !== undefined && vitals.businessKey !== '' ? (
            <code>{vitals.businessKey}</code>
          ) : (
            <span className="value-muted">(none)</span>
          )}
        </span>
        <span className="vital">
          <span className="vital-label">Started</span>
          <Ts iso={vitals.startTime} relative />
          {vitals.startedBy !== undefined && ` by ${vitals.startedBy}`}
        </span>
        {vitals.endTime !== undefined && (
          <span className="vital">
            <span className="vital-label">Ended</span>
            <Ts iso={vitals.endTime} relative />
            {vitals.durationMs !== undefined &&
              ` (took ${formatSeconds(Math.round(vitals.durationMs / 1000))})`}
          </span>
        )}
        {vitals.superProcessInstanceId !== undefined && (
          <span className="vital">
            <span className="vital-label">Called by</span>
            <Link to={`/inspect/${vitals.engineId ?? ''}/${vitals.superProcessInstanceId}`}>
              parent instance <code>{vitals.superProcessInstanceId}</code>
            </Link>
          </span>
        )}
        {!active && currentActivities.length > 0 && (
          <span className="vital">
            <span className="vital-label">Currently at</span>
            {currentActivities
              .map((activity) => activity.activityName ?? activity.activityId ?? '?')
              .join(', ')}
          </span>
        )}
      </div>

      {(vitals.status === 'SUSPENDED' || vitals.flags?.suspended === true) && (
        <SuspendedBy engineId={engineId} instanceId={instanceId} />
      )}

      {vitals.whyStuck !== undefined && (
        <WhyStuckStrip
          engineId={engineId}
          instanceId={instanceId}
          vitals={vitals}
          onCompare={onCompare}
          onOpenJobs={onOpenJobs}
          onShowOnDiagram={onShowOnDiagram}
        />
      )}

      {waits.length > 0 && (
        <p className="waiting-for">
          Waiting on:{' '}
          {waits.map((wait, index) => (
            <span key={`${String(index)}:${wait.lead}`}>
              {index > 0 && '; '}
              {wait.lead}
              {wait.time !== undefined && (
                <>
                  {` · ${wait.time.label} `}
                  <Ts iso={wait.time.iso} relative />
                </>
              )}
            </span>
          ))}
          {/* The box of a sub-process is no step to look for; the steps inside it are listed. */}
          {currentActivities.map(
            ({ activityId, activityName, activityType }) =>
              activityId !== undefined &&
              activityType !== 'subProcess' && (
                <ShowStep
                  key={activityId}
                  activityId={activityId}
                  name={activityName ?? activityId}
                  onShow={onShowOnDiagram}
                />
              ),
          )}
        </p>
      )}

      {!active && vitals.waitingFor !== undefined && vitals.waitingFor.length > 0 && (
        <p className="waiting-for">
          Waiting for:{' '}
          {vitals.waitingFor.map((wait, index) => (
            <span key={`${wait.kind ?? ''}:${String(index)}`} className="waiting-chip">
              {wait.kind === 'TIMER' ? (
                <>
                  timer
                  {wait.dueDate !== undefined && (
                    <>
                      {' due '}
                      <Ts iso={wait.dueDate} relative />
                    </>
                  )}
                </>
              ) : (
                `${(wait.kind ?? 'event').toLowerCase()} “${wait.name ?? '?'}”`
              )}
              {wait.activityId !== undefined && ` at ${wait.activityId}`}
            </span>
          ))}
        </p>
      )}
    </>
  )
}

/** One click to a step on the diagram; opens the collapsed sub-process it is in. */
function ShowStep({
  activityId,
  name,
  onShow,
}: {
  activityId: string
  name: string
  onShow: (activityId: string) => void
}) {
  return (
    <>
      {' '}
      <button
        type="button"
        className="copy-btn"
        onClick={() => {
          onShow(activityId)
        }}
      >
        show {name} on diagram
      </button>
    </>
  )
}

/** SPEC §4: error class, exception first line, deepest cause, failing activity, retries state. */
function WhyStuckStrip({
  engineId,
  instanceId,
  vitals,
  onCompare,
  onOpenJobs,
  onShowOnDiagram,
}: {
  engineId: string
  instanceId: string
  vitals: InstanceDetail
  onShowOnDiagram: (activityId: string) => void
  onCompare: () => void
  /** Selects the Errors & Jobs tab — where a retry's outcome line renders. */
  onOpenJobs: () => void
}) {
  const whyStuck = vitals.whyStuck
  // #936: the same cached read the Compare tab makes. Only an explicit found=false greys the
  // button; a pending or failed lookup is not "no sibling" (siblingState.ts).
  const nearest = useNearestSibling(engineId, instanceId)
  const noSibling = nearest.data?.found === false
  const noSiblingHintId = useId()
  if (whyStuck === undefined) return null
  const deadLetter = whyStuck.deadLetterJobs ?? 0
  const retrying = whyStuck.retryingJobs ?? 0
  const rootCause = distinctRootCause(whyStuck)
  return (
    <div className="why-stuck" role="alert">
      <p className="why-stuck-headline">
        {whyStuck.exceptionClass != null && (
          <>
            <strong>
              <code>{whyStuck.exceptionClass}</code>
            </strong>{' '}
          </>
        )}
        {whyStuck.exceptionFirstLine !== undefined ? (
          <code>{whyStuck.exceptionFirstLine}</code>
        ) : (
          'Failing without an exception message'
        )}
      </p>
      {rootCause !== undefined && (
        <p className="why-stuck-meta">
          Caused by: <code>{rootCause}</code>
        </p>
      )}
      <p className="why-stuck-meta">
        {whyStuck.failingActivityId !== undefined && (
          <>
            at <code>{whyStuck.failingActivityId}</code>
            <ShowStep
              activityId={whyStuck.failingActivityId}
              name={whyStuck.failingActivityId}
              onShow={onShowOnDiagram}
            />{' '}
            ·{' '}
          </>
        )}
        {whyStuck.failureTime !== undefined && (
          <>
            last failure <Ts iso={whyStuck.failureTime} relative copyIso /> ·{' '}
          </>
        )}
        {deadLetter > 0 && (
          <>
            {deadLetter} dead-letter job{deadLetter === 1 ? '' : 's'} (retries exhausted)
          </>
        )}
        {deadLetter > 0 && retrying > 0 && ' · '}
        {retrying > 0 && (
          <>
            {retrying} retrying
            {whyStuck.retriesRemaining !== undefined &&
              ` — ${String(whyStuck.retriesRemaining)} retries left`}
            {whyStuck.nextRetryDue !== undefined && (
              <>
                {', next attempt '}
                <Ts iso={whyStuck.nextRetryDue} relative />
              </>
            )}
          </>
        )}
        {' · '}details in the Errors &amp; Jobs tab
      </p>
      {/* #873: the fix first, visible to a mouse user — only once retries are exhausted. */}
      {deadLetter > 0 && (
        <>
          <RetryFailedJob
            engineId={engineId}
            instanceId={instanceId}
            onOpenJobs={onOpenJobs}
          />{' '}
        </>
      )}
      <button
        type="button"
        className="compare-cta"
        onClick={onCompare}
        disabled={noSibling}
        aria-describedby={noSibling ? noSiblingHintId : undefined}
      >
        Compare with a sibling — why did this one fail? →
      </button>
      {noSibling && (
        <>
          {' '}
          <ActionHint
            id={noSiblingHintId}
            text="No completed run of this definition version to compare with"
          />
          <SiblingAlternatives
            engineId={engineId}
            definitionKey={nearest.data?.processDefinitionKey ?? vitals.definitionKey}
          />
        </>
      )}
    </div>
  )
}

/** Diagram first, top half (SPEC §4): read-only bpmn-js with token + dead-letter markers. */
function DiagramSlot({
  engineId,
  instanceId,
  selectedActivityId,
  revealRequest,
  onSelect,
  divergence,
}: {
  engineId: string
  instanceId: string
  selectedActivityId?: string
  revealRequest: number
  onSelect: (activityId: string, isDeadLetter: boolean) => void
  /** Present only while the Compare tab is active — overlays ▲/△ on this one canvas. */
  divergence?: DivergenceMarkerSet
}) {
  const diagram = useInstanceDiagram(engineId, instanceId)
  // One stable markers object per data change — DiagramCanvas re-imports on change. When the
  // Compare tab is active, the sibling-diff overlay rides the SAME canvas (Option B).
  const markers = useMemo(
    () => ({
      activeActivityIds: diagram.data?.activeActivityIds ?? [],
      deadLetterActivityIds: diagram.data?.deadLetterActivityIds ?? [],
      subjectOnlyActivityIds: divergence?.subjectOnlyActivityIds ?? [],
      siblingOnlyActivityIds: divergence?.siblingOnlyActivityIds ?? [],
    }),
    [diagram.data, divergence],
  )
  const execution = useExecutionOverlay(
    engineId,
    instanceId,
    diagram.data?.xml,
    markers.activeActivityIds,
  )
  const timeline = useInstanceTimeline(engineId, instanceId)
  const links = useMemo(
    () => childLinks(timeline.data?.activities ?? [], engineId, instanceId),
    [timeline.data, engineId, instanceId],
  )
  const handleSelect = useCallback(
    (activityId: string) => {
      onSelect(activityId, markers.deadLetterActivityIds.includes(activityId))
    },
    [onSelect, markers],
  )
  if (diagram.isPending) return <div className="zero-state">Loading process diagram…</div>
  if (diagram.isError) {
    return (
      <div className="zero-state zero-warn">
        No diagram: {diagram.error.message}. The instance data below is unaffected.
      </div>
    )
  }
  if (diagram.data.xml === undefined || diagram.data.xml === '') {
    return <div className="zero-state">The engine holds no BPMN XML for this definition.</div>
  }
  return (
    <DiagramCanvas
      xml={diagram.data.xml}
      markers={markers}
      onSelectActivity={handleSelect}
      selectedActivityId={selectedActivityId}
      revealRequest={revealRequest}
      childLinks={links}
      execution={execution}
    />
  )
}
