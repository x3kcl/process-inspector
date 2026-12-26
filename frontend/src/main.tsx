import { StrictMode, Suspense, lazy, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Navigate, createBrowserRouter, useSearchParams, type RouteObject } from 'react-router'
// react-router v8: DOM-specific APIs (RouterProvider's hydration/ViewTransition/scroll-restoration
// wiring) moved to the 'react-router/dom' subpath; everything else stays on 'react-router'
// (the migration guide: only this import path changes for a data-mode SPA with no loaders/actions).
import { RouterProvider } from 'react-router/dom'
import { ApiError } from './api/client'
import { ChunkErrorBoundary } from './routing/ChunkErrorBoundary'
import { appRoutes } from './routing/routes'
import { hasSearch } from './search/urlState'
import { Shell } from './shell/Shell'
import { TriagePage } from './triage/TriagePage'
// #104 slice 2b (R-UXQ-08): import for its module-load side effect only — applies the
// persisted/system theme to <html> before the first render, so there's no flash of the
// wrong explicit override.
import './lib/theme'
// #104 slice 3/6 (R-UXQ-09): same rationale as theme.ts above — applies the persisted grid
// density to <html> before the first render.
import './lib/density'
import './styles.css'

// U3 (#88): code-split every page that carries a heavy dependency out of the entry chunk. Only
// TriagePage (the Stage-0 landing) stays eager. /inspect pulls in bpmn-js and /search + /audit pull
// in ag-grid — the two biggest deps — so lazy-loading them (mirroring the already-lazy CasePage +
// Stage-2 tab chunks) collapses the ~1.5 MB entry to ~240 kB; each heavy vendor is further isolated
// into its own long-cacheable chunk via manualChunks (see vite.config.ts) and loaded only on its route.
const SearchPage = lazy(() =>
  import('./search/SearchPage').then((m) => ({ default: m.SearchPage })),
)
const InspectPage = lazy(() =>
  import('./inspect/InspectPage').then((m) => ({ default: m.InspectPage })),
)
const CasePage = lazy(() => import('./case/CasePage').then((m) => ({ default: m.CasePage })))
const CasesPage = lazy(() => import('./case/CasesPage').then((m) => ({ default: m.CasesPage })))
const CaseInstancesPage = lazy(() =>
  import('./case/CaseInstancesPage').then((m) => ({ default: m.CaseInstancesPage })),
)
const AuditLogPage = lazy(() =>
  import('./ops/AuditLogPage').then((m) => ({ default: m.AuditLogPage })),
)
const AdminEnginesPage = lazy(() =>
  import('./admin/AdminEnginesPage').then((m) => ({ default: m.AdminEnginesPage })),
)
const EngineSystemPage = lazy(() =>
  import('./admin/EngineSystemPage').then((m) => ({ default: m.EngineSystemPage })),
)
const JobsExplorerPage = lazy(() =>
  import('./jobs/JobsPage').then((m) => ({ default: m.JobsPage })),
)
const AdminAccessPage = lazy(() =>
  import('./admin/AdminAccessPage').then((m) => ({ default: m.AdminAccessPage })),
)
const HousekeepingPage = lazy(() =>
  import('./admin/HousekeepingPage').then((m) => ({ default: m.HousekeepingPage })),
)
const CaseVersionsPage = lazy(() =>
  import('./case/CaseVersionsPage').then((m) => ({ default: m.CaseVersionsPage })),
)
const DefinitionVersionsPage = lazy(() =>
  import('./inspect/DefinitionVersionsPage').then((m) => ({ default: m.DefinitionVersionsPage })),
)
const DefinitionsPage = lazy(() =>
  import('./catalog/DefinitionsPage').then((m) => ({ default: m.DefinitionsPage })),
)
const DefinitionDetailPage = lazy(() =>
  import('./catalog/DefinitionDetailPage').then((m) => ({ default: m.DefinitionDetailPage })),
)
const DeploymentsPage = lazy(() =>
  import('./catalog/DeploymentsPage').then((m) => ({ default: m.DeploymentsPage })),
)
const DeploymentDetailPage = lazy(() =>
  import('./catalog/DeploymentDetailPage').then((m) => ({ default: m.DeploymentDetailPage })),
)
const PersonTaskSearchPage = lazy(() =>
  import('./tasks/PersonTaskSearchPage').then((m) => ({ default: m.PersonTaskSearchPage })),
)
const TaskBrowsePage = lazy(() =>
  import('./tasks/TaskBrowsePage').then((m) => ({ default: m.TaskBrowsePage })),
)
const RemediationDemandPage = lazy(() =>
  import('./admin/RemediationDemandPage').then((m) => ({ default: m.RemediationDemandPage })),
)
// Incident Ledger (R-BAU-10, docs/INCIDENT-LEDGER.md §8) — persisted failure-class history,
// distinct from the Stage-0 landing above.
const IncidentsPage = lazy(() =>
  import('./incidents/IncidentsPage').then((m) => ({ default: m.IncidentsPage })),
)
const IncidentDetail = lazy(() =>
  import('./incidents/IncidentDetail').then((m) => ({ default: m.IncidentDetail })),
)

/** Wrap a lazily-loaded route element in a Suspense boundary with a consistent fallback. */
function lazyRoute(node: ReactNode): ReactNode {
  return <Suspense fallback={<p className="muted">Loading…</p>}>{node}</Suspense>
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      // 4xx (bad filter, auth) will not heal on retry; engine-side 5xx gets one more try.
      retry: (failureCount, error) =>
        failureCount < 2 && !(error instanceof ApiError && error.status < 500),
    },
  },
})

/**
 * Pre-M3, "/" was Stage 1 and shared M2b links encoded the search on the root path.
 * Shared links are an incident primitive — they must keep replaying, so a root URL that
 * carries search params forwards to /search verbatim. A bare "/" is Stage 0 triage.
 */
function HomeRoute() {
  const [params] = useSearchParams()
  if (hasSearch(params)) return <Navigate to={`/search?${params.toString()}`} replace />
  return <TriagePage />
}

// #265: every lazy route gets the same errorElement — a stale tab's dynamic import() of a
// pre-redeploy chunk hash throws, and this catches it (see ChunkErrorBoundary.tsx) instead
// of falling through to react-router's default error screen. Declared per-route rather than
// once on the parent '/' route so a chunk failure replaces only the content area — Shell's
// topbar/omnibox/health strip stay mounted, not the whole app.
const chunkErrorElement = <ChunkErrorBoundary />

// SPEC §4: three stages, three routes — triage lands first, search is Stage 1,
// /inspect/{engineId}/{id} is the full-page, deep-linkable Stage 2.
// The shell route, the index route's boundary and the Not Found catch-all live in
// routing/routes.tsx (#856); this is the list of lazy pages.
const pages: RouteObject[] = [
  { path: 'search', element: lazyRoute(<SearchPage />), errorElement: chunkErrorElement },
  { path: 'jobs', element: lazyRoute(<JobsExplorerPage />), errorElement: chunkErrorElement },
  {
    path: 'tasks',
    element: lazyRoute(<PersonTaskSearchPage />),
    errorElement: chunkErrorElement,
  },
  {
    path: 'task-browser',
    element: lazyRoute(<TaskBrowsePage />),
    errorElement: chunkErrorElement,
  },
  {
    path: 'incidents',
    element: lazyRoute(<IncidentsPage />),
    errorElement: chunkErrorElement,
  },
  {
    path: 'incidents/:id',
    element: lazyRoute(<IncidentDetail />),
    errorElement: chunkErrorElement,
  },
  {
    path: 'inspect/:engineId/:instanceId',
    element: lazyRoute(<InspectPage />),
    errorElement: chunkErrorElement,
  },
  // Case Inspector Phase 2: the polymorphic CMMN sibling of /inspect (read-only, 6.8+).
  {
    path: 'case/:engineId/:caseInstanceId',
    element: lazyRoute(<CasePage />),
    errorElement: chunkErrorElement,
  },
  // The CMMN entry point (#905): case definitions per engine, and the list of their cases (#991).
  { path: 'cases', element: lazyRoute(<CasesPage />), errorElement: chunkErrorElement },
  {
    path: 'cases/instances',
    element: lazyRoute(<CaseInstancesPage />),
    errorElement: chunkErrorElement,
  },
  { path: 'audit', element: lazyRoute(<AuditLogPage />), errorElement: chunkErrorElement },
  {
    path: 'admin/housekeeping',
    element: lazyRoute(<HousekeepingPage />),
    errorElement: chunkErrorElement,
  },
  {
    path: 'admin/engines',
    element: lazyRoute(<AdminEnginesPage />),
    errorElement: chunkErrorElement,
  },
  {
    path: 'admin/engines/:id/system',
    element: lazyRoute(<EngineSystemPage />),
    errorElement: chunkErrorElement,
  },
  {
    path: 'admin/access',
    element: lazyRoute(<AdminAccessPage />),
    errorElement: chunkErrorElement,
  },
  {
    path: 'admin/remediation-demand',
    element: lazyRoute(<RemediationDemandPage />),
    errorElement: chunkErrorElement,
  },
  {
    path: 'definitions',
    element: lazyRoute(<DefinitionsPage />),
    errorElement: chunkErrorElement,
  },
  {
    path: 'definitions/:engineId/:key/versions',
    element: lazyRoute(<DefinitionVersionsPage />),
    errorElement: chunkErrorElement,
  },
  {
    path: 'case-definitions/:engineId/:key/versions',
    element: lazyRoute(<CaseVersionsPage />),
    errorElement: chunkErrorElement,
  },
  {
    path: 'definitions/:engineId/:definitionId',
    element: lazyRoute(<DefinitionDetailPage />),
    errorElement: chunkErrorElement,
  },
  {
    path: 'deployments',
    element: lazyRoute(<DeploymentsPage />),
    errorElement: chunkErrorElement,
  },
  {
    path: 'deployments/:engineId/:deploymentId',
    element: lazyRoute(<DeploymentDetailPage />),
    errorElement: chunkErrorElement,
  },
]

const router = createBrowserRouter(appRoutes({ shell: <Shell />, home: <HomeRoute />, pages }))

const rootElement = document.getElementById('root')
if (rootElement === null) throw new Error('missing #root element')

createRoot(rootElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
)
