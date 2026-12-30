import { useEffect, useMemo, useRef, useState } from 'react'
import NavigatedViewer from 'bpmn-js/lib/NavigatedViewer'
import type Canvas from 'diagram-js/lib/core/Canvas'
import type ElementRegistry from 'diagram-js/lib/core/ElementRegistry'
import type Overlays from 'diagram-js/lib/features/overlays/Overlays'
import { useNavigate } from 'react-router'
import { DiagramLegend } from './diagram/DiagramLegend'
import { DiagramToolbar } from './diagram/DiagramToolbar'
import { boxesAround, collapsedAncestors } from './diagram/drilldown'
import type { ChildLink } from './diagram/drilldown'
import type { ExecutionOverlay } from './diagram/executionOverlay'
import { presentKinds } from './diagram/markerKinds'
import type { GlyphTexts, MarkerKind, MarkerSets } from './diagram/markerKinds'
import { formatDurationMs } from '../lib/format'
import 'bpmn-js/dist/assets/diagram-js.css'
import 'bpmn-js/dist/assets/bpmn-js.css'
import 'bpmn-js/dist/assets/bpmn-font/css/bpmn.css'

export interface DiagramMarkers {
  /** Activity ids currently holding a token — green/blue highlight. */
  activeActivityIds: string[]
  /** Activity ids with dead-letter jobs — red ⚠ badge. */
  deadLetterActivityIds: string[]
  /**
   * Sibling-diff divergence (SPEC §5.2/§10a): the two runs are differentiated by STROKE
   * STYLE + glyph, never hue. Subject-only activities get a solid/heavy outline + ▲ badge;
   * sibling-only get a dashed outline + △ badge. Absent on the normal single-instance diagram.
   */
  subjectOnlyActivityIds?: string[]
  siblingOnlyActivityIds?: string[]
  /** Version diff (#483): elements present only on the diagram being shown. */
  addedActivityIds?: string[]
  /** Version diff (#483): same id, different name, type, or sequence-flow endpoints. */
  changedActivityIds?: string[]
  /**
   * Migration mapping editor (#498): pre-check findings and mapped activities. Stroke style
   * + glyph + label, never hue alone — blocker ✖ (dotted heavy), warning ! (long dash),
   * mapped ↦ (badge only, so it stacks with a finding outline).
   */
  blockerActivityIds?: string[]
  warningActivityIds?: string[]
  mappedActivityIds?: string[]
  /** Definition heat (#785): badge ids by tier; text per id comes in through `glyphTexts`. */
  heatDominantActivityIds?: string[]
  heatWarmActivityIds?: string[]
  heatCoolActivityIds?: string[]
}

interface Props {
  /** BPMN 2.0 XML with diagram interchange, exactly as the engine stores it. */
  xml: string
  markers: DiagramMarkers
  /** Synchronized selection with the tabs (SPEC §4): clicks report the activity id. */
  onSelectActivity?: (activityId: string) => void
  /** The activity currently selected FROM the tabs — highlighted and scrolled to. */
  selectedActivityId?: string
  /** Bumped per "show on diagram" click, so asking again re-opens a plane the operator left. */
  revealRequest?: number
  /** Call activity id → its child instance, drawn as a ↗ link on the shape. */
  childLinks?: Map<string, ChildLink>
  /**
   * Issue #102 diagram-click picker: multi-select node sets a caller (e.g.
   * ChangeStateModal) maintains itself — clicks still report up via onSelectActivity
   * unchanged, this prop only drives the VISUAL marker set. Differentiated by stroke
   * style + glyph (S/T badges), never hue alone, matching the sibling-diff precedent.
   * Absent/empty on every other diagram — a plain array diff against the previous
   * render, so passing the same reference twice is a no-op.
   */
  pickerSourceIds?: string[]
  pickerTargetIds?: string[]
  /**
   * #677 execution overlay from the timeline: route taken, completed / armed-not-taken
   * nodes, duration badges. Absent (timeline pending or failed) = the plain markers only.
   */
  execution?: ExecutionOverlay
  /** Per-id badge text for a kind (e.g. the heat badges); the execution overlay adds its own. */
  glyphTexts?: GlyphTexts
}

type DiagramElement = NonNullable<ReturnType<ElementRegistry['get']>>

interface SelectionEvent {
  element?: DiagramElement
}

const ZOOM_STEP = 1.25
/** After bpmn-js' own drill-down centering (default priority 1000). */
const LOW_PRIORITY = 500

/** Centred fit; returns the resulting viewbox key. diagram-js centres on any truthy second
 *  argument ('auto' in its docs); its typings only admit a Point. */
function fit(canvas: Canvas): string {
  canvas.zoom('fit-viewport', 'auto' as unknown as Parameters<Canvas['zoom']>[1])
  return viewboxKey(canvas)
}

/** Pan + zoom only: width/height follow the host size, which is what a resize changes. */
function viewboxKey(canvas: Canvas): string {
  const { x, y, scale } = canvas.viewbox()
  return [x, y, scale].join()
}

/**
 * Read-only bpmn-js viewer (SPEC §4 Stage 2: diagram first, top half). NavigatedViewer =
 * zoom/pan without modeling. The bpmn.io watermark the viewer injects is a license term
 * (R-GOV-05) and is left exactly as rendered — nothing here may touch it.
 *
 * Import and decoration are split: `importXML` runs only when `xml` changes; a marker or
 * picker change repaints on the live canvas (pan/zoom untouched, no flicker).
 *
 * A collapsed sub-process has a plane of its own; bpmn-js brings the button that opens it and the
 * breadcrumbs back. Markers and badges are painted on every plane at once.
 */
export function DiagramCanvas({
  xml,
  markers,
  onSelectActivity,
  selectedActivityId,
  revealRequest,
  childLinks,
  pickerSourceIds,
  pickerTargetIds,
  execution,
  glyphTexts: extraTexts,
}: Props) {
  const frameRef = useRef<HTMLDivElement | null>(null)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewerRef = useRef<NavigatedViewer | null>(null)
  // Bumped after each successful XML import so the decoration effects re-apply on the
  // fresh canvas (import wipes all markers and overlays).
  const [importGeneration, setImportGeneration] = useState(0)
  const [fullscreen, setFullscreen] = useState(false)
  // React 19 typings dropped the zero-arg useRef<T>() overload — explicit undefined
  // initializer, same runtime behavior as before.
  const prevSelectedRef = useRef<string | undefined>(undefined)
  // Undoes the current decoration; null right after an import (nothing painted yet).
  const clearMarkersRef = useRef<(() => void) | null>(null)
  // The viewbox of our last fit: while the operator has not panned/zoomed away from it, a
  // host resize (the page layout settling after import, full screen) re-fits.
  const fittedRef = useRef<string | null>(null)
  // False while an import runs: the root it sets is fitted once, after the import.
  const importedRef = useRef(false)
  // The click listener is bound ONCE with the viewer; the ref keeps it pointed at the
  // latest callback so a re-render (e.g. fresh marker data) never leaves it stale.
  const onSelectRef = useRef(onSelectActivity)
  onSelectRef.current = onSelectActivity

  const navigate = useNavigate()
  const navigateRef = useRef(navigate)
  navigateRef.current = navigate

  // "Path" on/off (#677): view-only, not persisted.
  const [showPath, setShowPath] = useState(true)
  const overlay = showPath ? execution : undefined

  const ancestors = useMemo(() => collapsedAncestors(xml), [xml])
  const { sets, texts } = useMemo(() => {
    // A collapsed box shows the worst state of the steps it hides: failed, then active, then done.
    const active = [
      ...new Set([
        ...markers.activeActivityIds,
        ...boxesAround(markers.activeActivityIds, ancestors),
      ]),
    ]
    const failedInside = boxesAround(markers.deadLetterActivityIds, ancestors).filter(
      (id) => !markers.deadLetterActivityIds.includes(id),
    )
    const base: MarkerSets = {
      ...markers,
      activeActivityIds: active,
      deadLetterInsideActivityIds: failedInside,
      pickerSourceIds,
      pickerTargetIds,
    }
    const glyphTexts: GlyphTexts = { ...extraTexts }
    if (overlay === undefined) return { sets: base, texts: glyphTexts }
    // Active and dead-letter markers win over completed / armed on the same node.
    const live = new Set([...active, ...markers.deadLetterActivityIds, ...failedInside])
    const repeated = [...overlay.takenFlows].filter(([, count]) => count > 1)
    glyphTexts.repeatedFlowIds = new Map(repeated.map(([id, count]) => [id, `×${String(count)}`]))
    glyphTexts.durationActivityIds = new Map(
      [...overlay.durations].map(([id, ms]) => [
        id,
        formatDurationMs(ms) + (id === overlay.slowestId ? ' · slowest' : ''),
      ]),
    )
    return {
      sets: {
        ...base,
        completedActivityIds: overlay.completed.filter((id) => !live.has(id)),
        armedActivityIds: overlay.armedNotTaken.filter((id) => !live.has(id)),
        takenFlowIds: [...overlay.takenFlows.keys()],
        repeatedFlowIds: repeated.map(([id]) => id),
        durationActivityIds: [...overlay.durations.keys()],
      },
      texts: glyphTexts,
    }
  }, [markers, ancestors, pickerSourceIds, pickerTargetIds, overlay, extraTexts])
  const kinds = useMemo(() => presentKinds(sets), [sets])

  // One viewer per mount.
  useEffect(() => {
    const host = hostRef.current
    if (host === null) return
    const viewer = new NavigatedViewer({ container: host })
    viewerRef.current = viewer
    viewer.on('element.click', (event: SelectionEvent) => {
      const element = event.element
      if (element === undefined) return
      // The background of an opened sub-process is no step to select.
      const isRoot = element === viewer.get<Canvas>('canvas').getRootElement()
      if (isRoot && element.id.endsWith('_plane')) return
      onSelectRef.current?.(element.id)
    })
    // Opening or leaving a sub-process: fit the plane, as a fresh import is.
    viewer.on('root.set', LOW_PRIORITY, () => {
      if (importedRef.current) fittedRef.current = fit(viewer.get<Canvas>('canvas'))
    })
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            // Hidden or already out of the page (a link to another instance): nothing to fit.
            if (host.clientWidth === 0) return
            const canvas = viewer.get<Canvas>('canvas')
            const untouched = fittedRef.current === viewboxKey(canvas)
            canvas.resized()
            if (untouched) fittedRef.current = fit(canvas)
          })
    observer?.observe(host)
    return () => {
      observer?.disconnect()
      viewerRef.current = null
      viewer.destroy()
    }
  }, [])

  // Import ONLY on an XML change; centred fit on every fresh import.
  useEffect(() => {
    const viewer = viewerRef.current
    if (viewer === null) return
    let cancelled = false
    importedRef.current = false
    void viewer
      .importXML(xml)
      .then(() => {
        if (cancelled) return
        importedRef.current = true
        fittedRef.current = fit(viewer.get<Canvas>('canvas'))
        // #168 (lower-severity finding, mitigated but not fixed by the diagram already
        // having a plain-text twin elsewhere on the page): bpmn-js injects its own root
        // <svg> with tabindex="0" for keyboard pan/zoom — a real, already-interactive tab
        // stop with no accessible name at all. aria-label only (not role — the element's
        // native interactive pan/zoom semantics stay intact, unlike role="img" which would
        // claim it's a static, non-interactive picture).
        // The canvas svg by its place: the icon of a drill-down button comes first in the DOM.
        const svg = hostRef.current?.querySelector('.djs-container > svg')
        svg?.setAttribute('aria-label', 'BPMN process diagram — pannable and zoomable canvas')
        clearMarkersRef.current = null
        prevSelectedRef.current = undefined
        setImportGeneration((generation) => generation + 1)
      })
      .catch(() => {
        // Import errors surface via the host page's error state; the canvas stays empty.
      })
    return () => {
      cancelled = true
    }
  }, [xml])

  // Repaint: remove the previous decoration, apply the current one — no re-import.
  useEffect(() => {
    const viewer = viewerRef.current
    if (viewer === null || importGeneration === 0) return
    clearMarkersRef.current?.()
    clearMarkersRef.current = paintMarkers(viewer, kinds, sets, texts)
  }, [kinds, sets, texts, importGeneration])

  // The child-instance links; they come from the timeline, which may arrive after the markers.
  useEffect(() => {
    const viewer = viewerRef.current
    if (viewer === null || importGeneration === 0 || childLinks === undefined) return
    const overlays = viewer.get<Overlays>('overlays')
    const added: string[] = []
    for (const [id, { href, label }] of childLinks) {
      const link = document.createElement('a')
      link.className = 'diagram-child-link'
      link.href = href
      link.title = label
      link.setAttribute('aria-label', label)
      link.textContent = '↗'
      link.addEventListener('click', (event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey) return // new tab or window
        event.preventDefault()
        void navigateRef.current(href)
      })
      try {
        added.push(
          overlays.add(id, 'diagram-child', { position: { bottom: 4, right: 0 }, html: link }),
        )
      } catch {
        // An id the diagram does not know must not kill the render.
      }
    }
    return () => {
      for (const overlayId of added) overlays.remove(overlayId)
    }
  }, [childLinks, importGeneration])

  // Tab→diagram sync (SPEC §4): the selected activity gets its own marker, the plane it is drawn
  // on is opened, and it is scrolled into view only when it is not already fully visible.
  useEffect(() => {
    const viewer = viewerRef.current
    if (viewer === null || importGeneration === 0) return
    const canvas = viewer.get<Canvas>('canvas')
    const previous = prevSelectedRef.current
    if (previous !== undefined && previous !== selectedActivityId) {
      try {
        canvas.removeMarker(previous, 'marker-selected')
      } catch {
        // The previous id may not exist on a re-imported diagram.
      }
    }
    prevSelectedRef.current = selectedActivityId
    if (selectedActivityId === undefined) return
    try {
      canvas.addMarker(selectedActivityId, 'marker-selected')
      const root = canvas.findRoot(selectedActivityId)
      if (root !== undefined && root !== canvas.getRootElement()) canvas.setRootElement(root)
      if (!fullyVisible(viewer, selectedActivityId)) canvas.scrollToElement(selectedActivityId)
    } catch {
      // An id the diagram does not know must not kill the render.
    }
  }, [selectedActivityId, revealRequest, importGeneration])

  // Full screen changes the host size: tell the canvas, then re-fit. Only the canvas that
  // enters or leaves full screen reacts — a second canvas on the page keeps its pan/zoom.
  useEffect(() => {
    let mine = false
    const onChange = () => {
      const now = document.fullscreenElement === frameRef.current
      if (!now && !mine) return
      mine = now
      setFullscreen(now)
      const canvas = viewerRef.current?.get<Canvas>('canvas')
      if (canvas === undefined) return
      canvas.resized()
      fittedRef.current = fit(canvas)
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
    }
  }, [])

  const zoomBy = (factor: number) => {
    const canvas = viewerRef.current?.get<Canvas>('canvas')
    canvas?.zoom(canvas.zoom() * factor)
  }

  return (
    <div className="diagram-frame" ref={frameRef}>
      <DiagramToolbar
        onFit={() => {
          const canvas = viewerRef.current?.get<Canvas>('canvas')
          if (canvas !== undefined) fittedRef.current = fit(canvas)
        }}
        onZoomIn={() => {
          zoomBy(ZOOM_STEP)
        }}
        onZoomOut={() => {
          zoomBy(1 / ZOOM_STEP)
        }}
        onFullscreen={
          document.fullscreenEnabled
            ? () => {
                if (document.fullscreenElement === frameRef.current) void document.exitFullscreen()
                else void frameRef.current?.requestFullscreen()
              }
            : undefined
        }
        fullscreen={fullscreen}
        path={execution === undefined ? undefined : { on: showPath, onChange: setShowPath }}
      />
      {overlay?.partial === true && (
        <p className="strip-note diagram-partial" role="status">
          Route incomplete — the engine page cap truncated the timeline, so the path shown may stop
          early.
        </p>
      )}
      {overlay?.routeUnknown === true && (
        <p className="strip-note diagram-route-unknown" role="status">
          Route not shown — this engine version does not record the route taken, so finished steps
          are marked completed without the path between them.
        </p>
      )}
      <div className="diagram-canvas" ref={hostRef} />
      <DiagramLegend kinds={kinds} />
    </div>
  )
}

function fullyVisible(viewer: NavigatedViewer, id: string): boolean {
  const element = viewer.get<ElementRegistry>('elementRegistry').get(id) as
    { x?: number; y?: number; width?: number; height?: number } | undefined
  if (element?.x === undefined || element.y === undefined) return false
  const box = viewer.get<Canvas>('canvas').viewbox()
  // A fit rounds its scale, so an edge row can poke out by a fraction of a pixel — 2 screen
  // px of slack keeps a click on such a row from jolting the model.
  const slack = 2 / box.scale
  return (
    element.x >= box.x - slack &&
    element.y >= box.y - slack &&
    element.x + (element.width ?? 0) <= box.x + box.width + slack &&
    element.y + (element.height ?? 0) <= box.y + box.height + slack
  )
}

/**
 * Applies each present marker kind (class + optional role="img" glyph badge) and returns the
 * undo. Best-effort decoration: an id the diagram does not know (stale selection)
 * must not kill the render.
 */
function paintMarkers(
  viewer: NavigatedViewer,
  kinds: MarkerKind[],
  sets: MarkerSets,
  texts: GlyphTexts,
): () => void {
  const canvas = viewer.get<Canvas>('canvas')
  const overlays = viewer.get<Overlays>('overlays')
  const added: [string, string][] = []
  const overlayIds: string[] = []
  for (const kind of kinds) {
    for (const id of sets[kind.key] ?? []) {
      try {
        canvas.addMarker(id, kind.markerClass)
        added.push([id, kind.markerClass])
        if (kind.glyph !== undefined) {
          const text = texts[kind.key]?.get(id)
          const label = text === undefined ? kind.label : `${kind.label}: ${text}`
          const element = viewer.get<ElementRegistry>('elementRegistry').get(id) as
            { type?: string } | undefined
          const type = element?.type
          const eventPosition =
            type?.endsWith('Event') === true ? kind.glyph.eventPosition : undefined
          const onEvent = eventPosition !== undefined
          overlayIds.push(
            overlays.add(id, 'diagram-marker', {
              position: eventPosition ?? kind.glyph.position,
              html: `<span class="${kind.glyph.className}${onEvent ? ' glyph-above' : ''}" role="img" aria-label="${label}" title="${label}">${text ?? kind.glyph.text}</span>`,
            }),
          )
        }
      } catch {
        // best-effort decoration
      }
    }
  }
  return () => {
    for (const [id, markerClass] of added) {
      try {
        canvas.removeMarker(id, markerClass)
      } catch {
        // gone with a re-import
      }
    }
    for (const overlayId of overlayIds) overlays.remove(overlayId)
  }
}
