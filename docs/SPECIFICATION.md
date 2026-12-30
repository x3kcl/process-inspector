# 📄 SPECIFICATION — Flowable Multi-Instance Process Inspector

Status: **v3.7** · Owner: workflow platform team ·
Inspired by IBM BAW Process Inspector; refined against Camunda Operate/Cockpit, Temporal,
Flowable Control, Conductor/Orkes, Airflow and Step Functions, and a four-seat design review
(workflow-engine expert, senior support engineer, lead developer, UX expert — see
[DESIGN-REVIEW.md](DESIGN-REVIEW.md)).

## 0. Glossary (normative — UI copy links to these definitions)

- **Engine** — one registered Flowable REST endpoint (a registry entry). Never used for the
  Flowable runtime concept in UI copy.
- **Process instance** — one run of a process definition. UI copy never says bare "instance".
- **FAILED** — the instance holds ≥1 dead-letter job: retries exhausted, it will NOT run
  again without operator action. Chip copy: "FAILED — needs action".
- **RETRYING** — a job has failed ≥1 time but retries remain; the engine will retry
  automatically; it may self-heal. Chip copy: "RETRYING (n/m, auto)". *(Internal flag name
  `hasFailingJobs` is unchanged; the display term was renamed from "FAILING" because "-ing"
  reads as more urgent than "-ed" and drove mis-triage in walkthroughs.)* The chip may carry a
  self-heal lane badge summarizing this class's recorded tendency to self-heal — see below
  ([RETRYING-RISK-LANE.md](RETRYING-RISK-LANE.md), R2, #351/#352).
- **Self-heal** — a RETRYING class leaving the failing state through engine-scheduled retries
  alone, with no operator verb involved. Measured per error class from recorded history;
  displayed as a lane on the RETRYING chip.
- **Retrying spell** — one observed contiguous period (≥1 sampler bucket, 60s) in which an
  error class held jobs in the RETRYING state; ends by self-healing or by escalation to
  dead-letter. The unit of self-heal evidence.
- **Self-heal lane** — the informational badge `usually self-heals / mixed self-heal record /
  rarely self-heals / no reliable self-heal history yet`, derived from completed retrying
  spells with a minimum-sample floor and hysteresis
  ([RETRYING-RISK-LANE.md](RETRYING-RISK-LANE.md) §4). Informational only: it never enables,
  disables, or softens any corrective action.
- **Job lanes** — Flowable's four job queues: executable, timer, suspended, dead-letter, plus history jobs when `management/history-jobs` exists (otherwise the strip says not available, never 0).
  The lane a job sits in IS the diagnosis. A **fifth lane — external-worker jobs** (v1.x #7,
  read-only, Flowable 6.8+ only) sits alongside them, capability-gated: it renders only on a
  supporting engine (`EngineCapabilities.externalWorkerJobs`) and its crux column is the
  **lock owner** — who holds the task and until when. Sourced from the External Worker REST
  API, not the management queues; the active count is surfaced in the vitals diagnostic summary.
- **Error class / signature** — the normalized, versioned exception signature (§4) that
  groups failures; the binding key for acknowledgments, annotations and playbooks.
- **Verb** — one corrective action from the §5 catalog.
- **Composite ID** — `engineId:processInstanceId`; split on the FIRST `:`.
- **Sibling** — another instance of the same definition version, used for comparison (§5.2).

## 1. System overview

The Process Inspector is a centralized administrative tool used by support teams and workflow
administrators to investigate, troubleshoot, and **fix** runtime problems with process
instances across **multiple Flowable environments** from one UI — strictly via the Flowable
V6 REST API.

**The primary user** is an on-call support engineer under incident pressure — an intermittent
user of this tool who lives in tickets and logs. Every design decision is judged against the
incident loop: **FIND → ORIENT → DIAGNOSE → FIX → VERIFY**, plus **HANDOVER** to the next
shift. Secondary personas with stated requirements (register R-BAU-*, §9): the **day-shift
BAU engineer** (sweeps, watchlists, hygiene), the **platform administrator** (registry,
secrets, claim mapping — registry validation errors fail fast and name the offending entry),
the **auditor** (export + read access, §9), and the **shift lead** (operations log, reports).

**Stakeholders** (R-GOV-03): product sponsor (pays, approves scope) · per-engine owner
(approves machine account + fencing, signs read-write enablement) · support team lead (pilot
owner) · security reviewer (release gate). v1 success precondition: **≥3 engines registered
(≥1 prod) at pilot start with signed onboarding checklists** (the ARCH §6 recipe is that
checklist).

### Design principles (locked)
1. **Degrade, don't blank** — an unreachable engine yields labeled partial results, never a
   failed search.
2. **Partial and labeled beats complete and false** — never render a status, count, or result
   set derived from truncated data without marking it. A truncated dead-letter scan must never
   let a failed instance impersonate a healthy one.
3. **Friction proportional to blast radius** — a graduated guard ladder, from zero-modal retry
   to typed, target-specific confirmation; unscoped destructive bulk is refused outright.
4. **Every verb says what it preserves** — retry/rerun/restart/change-state each state, in the
   UI, what happens to history, variables, instance ID, and definition version.
5. **The UI is an affordance over the API** — every search and action can show its equivalent
   REST call ("copy as cURL"); everything the UI does is scriptable.
6. **Honest capabilities** — features the target engine version (or the REST API itself)
   cannot support are greyed with the reason, never hidden and never faked.

## 2. Core architecture & multi-instance handling

- **Engine Registry** — configuration of multiple Flowable REST endpoints with per-engine
  auth (env-ref secrets), environment tag (`dev|test|prod`), timeouts, optional `tenant-id`,
  and probed runtime state (version, reachability, capability flags). Each entry stores the
  **full base URL including the context path** (`…/flowable-rest/service` on the standalone
  image, `…/process-api` on an embedded engine) — the BFF appends only the standard resource
  paths and **never assumes a path shape** outside config.
- **Engine-side fencing (target architecture for embedded engines)** — engines that embed
  Flowable expose the API via `flowable-spring-boot-starter-rest` mounted at a dedicated
  path (e.g. `/process-api/**`), guarded by a **stateless** Spring Security filter chain
  requiring Basic auth from a dedicated machine account (`inspector-svc` holding
  `access-rest-api`) **and** network-scoped strictly to the Inspector BFF's IP space.
  Recipe, proxy/ingress caveats and the attribution interceptor: ARCHITECTURE §6.
- **API aggregation** — the backend is a BFF: one origin, one session; searches fan out in
  parallel with per-engine timeouts and a partial-result envelope.
- **Integration** — strictly Flowable V6 REST (`/query/*`, `/history/*`, `/runtime/*`,
  `/management/*`, `/repository/*`). No engine-DB access, no embedded engines. The BFF
  **whitelists** engine paths — never a blind proxy (flowable-rest authorization is binary,
  so BFF RBAC is the only real permission layer).
- **Persistence** — one small PostgreSQL owned by the BFF (from M4): audit log, instance
  notes, bulk-job state + per-item reports, the job-lane snapshot time-series (v2/M4),
  per-user saved views + recent searches (v2/M4), registry CRUD (v2).
- **Resiliency & circuit breaking (the "do no harm" rule)** — the engines are often already
  under severe load or DB contention *exactly when this tool is in use*. The BFF wraps all
  outbound engine calls in **circuit breakers (Resilience4j)** with strict timeouts: a
  struggling engine must not cause thread starvation in the BFF, and an open circuit must
  not be tipped over by aggressive fan-out (DLQ scans, triage aggregations). An open
  circuit renders as the standard per-engine error envelope ("circuit open — engine
  shedding load"), never a failed search.
- **Audit golden master (the service-account problem)** — because all API mutations arrive
  at the engine under the shared service account, Flowable's native history tables
  (`ACT_HI_IDENTITYLINK`, `ACT_HI_DETAIL`, `ACT_HI_TASKINST`) record *the service account*
  as the actor for every task completion, variable edit and state change. **The BFF's
  Postgres audit log (§9) is therefore the definitive system of record for human
  accountability** — not a dashboard nicety. The UI states this where it matters (the Audit
  tab notes "engine-side history attributes these actions to the service account"), and
  operator onboarding must teach it: querying the Flowable DB will no longer tell you which
  engineer moved the token. Where we control the engine deployment (e.g. flap, ARCHITECTURE
  §6), the BFF additionally sends `X-Forwarded-User` for an engine-side interceptor to
  attribute natively — optional, per-engine (`forward-user`, **off by default**), never relied
  upon. The forwarded value is the **same actor the audit row records** (break-glass namespaced
  `break-glass-<user>`); it is trustworthy only over an authenticated/isolated BFF→engine channel,
  and the BFF scrubs any client-supplied inbound `X-Forwarded-User` so it can never be reflected.
- **Tenant-scoped RBAC** — when OIDC is used, roles map to **(role, engineId, tenantId)
  scopes**, not global grants: ADMIN on `orders-tenant-A` must not authorize actions on
  `orders-tenant-B` or on another engine. Enforced in the BFF guard layer; the UI greys
  out-of-scope actions with the RBAC reason. Roles are **layered, not binary** (R-SAFE-01):
  `VIEWER` (read-only) → **`RESPONDER`** (tier-0 verbs + unstick + notes — no variable
  writes, no token moves; the L1/L2 runbook tier) → `OPERATOR` (adds tiers 1–2) → `ADMIN`
  (adds tiers 3–4). **"Signed in" is not a tier (R-SAFE-17, #758):** every data read needs at
  least VIEWER on some engine (or a global ladder role — the REGISTRY_ADMIN/ACCESS_ADMIN fleet
  grants are orthogonal and confer no read); a signed-in user with no role anywhere — an
  OIDC user whose groups map to nothing — gets `403 no-engine-role` on every gated read and the
  SPA shows "No access granted yet — ask an Inspector admin". A fleet-grant holder with no engine
  role (#771) is refused the same reads (the floor never widens) and the SPA shows an "admin only"
  shell instead, decided from `GET /api/me` alone: no engine strip, triage, ops drawer, omnibox or
  SSE; nav offers only the admin pages they hold; they land on `/admin/engines` (else
  `/admin/access`) with one line saying they have administrative access but no engine role. Only `GET /api/me` (who am I),
  `GET /api/meta` (non-sensitive config) and the auth/health/contract doors stay open to them.
  **`METRICS` (#772)** is a third orthogonal fleet grant beside `REGISTRY_ADMIN` and
  `ACCESS_ADMIN`: it reads the metrics-bearing actuator endpoints (`/actuator/prometheus`,
  `/actuator/info`) and nothing else — no engine role, no admin page. Those two endpoints need
  `METRICS` or ADMIN on every engine and tenant (an engine-scoped ADMIN, a lesser rung and the
  other fleet grants get `403`, unauthenticated `401`); health/liveness/readiness stay open.
  Granted like the other fleet grants (the `/admin/access` API + UI under four-eyes, the DB store,
  the optional `inspector.security.metrics-group` IdP group), audited (`grant-add`/`grant-remove`),
  shown as `metrics` in `GET /api/me`.
  Deployments MAY override the role→verb matrix with per-verb grants
  `(role, verb, engineId, tenantId)`; tooltips cite the missing grant. OIDC delivers
  identity + coarse groups only; the group→scope mapping is BFF-owned, change-audited
  config (ADR-003 names the pilot IdP and its claim contract). **Mapping storage decided
  (R-SAFE-12):** the mapping lives in a **separately mounted, hot-reloaded file** (same
  mechanism as `password-file` refs: re-read on a ≤60 s TTL, content-hash change logged as
  an audited config event) — NOT inside `application.yml`. Adding an engineer to a scope
  mid-incident is a mounted-file edit applied within a minute, no pipeline run, no restart;
  the platform-administrator SLA is stated in the runbook ("scope grant effective ≤5 min").
  If even that path is unavailable, break-glass (§6) is the fallback. A CRUD UI over the
  same store is v2, with its own guard tier.
- **Protected instances** (R-SAFE-05) — L3+ may mark a composite ID (#165) or a whole
  definition key (#172) `protected` (reason required; setting/removing is tier-3, audited).
  Below the configured role floor, ALL verbs are disabled-with-reason ("protected — L3 action
  required"); protection badge on rows, vitals header, and inside every confirm; bulk and
  group operations auto-exclude protected members, reported as `skipped (protected)`.
  **Enforcement boundary (#172, extended #184):** definition-key protection is checked
  wherever the target's definition key is already resolved without an extra engine
  round-trip — the two definition-scoped verbs (suspend/activate-definition), instance
  migration, every job/instance/task-targeting `CorrectiveActionService` verb (retry,
  terminate, task actions…, each populating the key from a fetch it already makes),
  `FlowSurgeryService`'s change-state and restart-as-new, and bulk's per-item dispatch
  (`BulkJobService` resolves each target's definition key server-side via a batched
  runtime query at submit time — never trusting a client-supplied key — and settles
  protected items as `skipped_protected` before any are dispatched). Still open:
  `EDIT_VARIABLE`/`UNSTICK_EVENT` (execution-scoped fetches that don't carry a definition
  ID) and CMMN targets (a different protection concept entirely, not just a missing
  field) — extending either needs a genuinely extra engine round-trip or new design, not
  wiring; no follow-up filed until a concrete need surfaces.
- **Read-only engine mode** (R-GOV-04) — registry `mode: read-write | read-only`; the BFF
  rejects every mutating verb against a read-only engine (greyed: "engine registered
  read-only"). This is the rollout ramp: prod engines onboard read-only first; mutation
  rights are enabled per engine on the owning team's written sign-off.
- **Quantified service levels** (R-NFR-01..07) — the numbers behind every "bounded/capped"
  in this spec are normative config defaults and CI test assertions: ≤10 engines per
  fan-out; grid-bulk cap 200 / query-bulk 5,000; per-engine dispatch concurrency 4 +
  250 ms stagger; variable preview 8 KiB (full ≤5 MiB); retry-now timeout 30 s → UNKNOWN;
  triage cache TTL 20 s, Refresh bypass 1/10 s for the shared cache; search P95 ≤3 s (5 engines) /
  FAILED-only ≤5 s at 5k DLQ / landing warm ≤500 ms / omnibox ≤2 s; reasons ≥10 chars;
  mutations governed by registry `write-ms`. Operating envelope: ≤5M historic / 100k
  active instances per engine; DLQ fully handled ≤5k, labeled-functional ≤50k; history
  level ≥ `activity` probed and required for Timeline/sibling-diff.

Full topology, composite-ID rule (`engineId:processInstanceId`), and the search-plan joins:
[ARCHITECTURE.md](ARCHITECTURE.md).

## 3. Status model (the FAILED join, corrected)

Flowable has no FAILED instance state; failure lives in job queues. Status is derived in the
BFF — as **flags, not a single value** (statuses collide in reality: a suspended instance can
hold dead-letter jobs):

| Flag | Source |
|---|---|
| `ended` | historic instance `endTime != null` |
| `suspended` | runtime instance `suspended` field (per-row enrichment) |
| `hasDeadLetterJobs` | dead-letter scan (paged to exhaustion, or DLQ-driven plan) |
| `hasFailingJobs` | **FAILING tier**: `/management/jobs?withException=true` + `/management/timer-jobs?withException=true` — failing but retries remaining (retrying jobs park in the timer table between attempts) |
| `failedInSubprocess` | dead-letter job in a call-activity **child**; resolved up the `superProcessInstanceId` chain to the searched root |

The UI renders a primary chip (`COMPLETED / FAILED / RETRYING / SUSPENDED / ACTIVE`, in that
precedence — display terms per the §0 glossary; "FAILED — needs action" vs "RETRYING (n/m,
auto)"). **Terminated ≠ completed (#118/#105):** Flowable ends a normally-completed AND a
terminated/deleted instance the same way (an `endTime`), so the derived status ENUM stays
`COMPLETED` for both (the 5-value set + the search facets/counts must not churn). But the
instance-detail chip must not lie — when the historic row carries a termination signal (a
`deleteReason`, or a `state` other than `COMPLETED`: `EXTERNALLY_/INTERNALLY_TERMINATED`,
`DELETED`), the detail vitals carry a `terminationReason` and the chip DISPLAYS **`TERMINATED`**
(reason in its tooltip, dark fill distinct in lightness not hue) instead of `COMPLETED`. This is
a display-only honesty override on the detail header, not a sixth status. The chip also carries
**secondary badges** for collisions ("SUSPENDED · has dead-letter jobs") and
subprocess roll-up ("FAILED — in subprocess *chargePayment*", which **deep-links to the
failing child's Errors & Jobs tab** — the retry lives on the child; the parent must never be
a dead end, R-UXQ-11). Search filters operate on flag predicates. CMMN-scoped jobs (null
`processInstanceId`) are filtered out of every join; row DTOs carry `scopeType` from day one
for future CMMN support. The Stage-0 triage instead **counts** the dead-letters it excludes
as `outOfScopeDeadletters` (a co-deployed CMMN engine shares the job tables, so its failing
jobs surface in the process-api dead-letter lane as null-`processInstanceId` orphans) — so
the health strip's dead-letter count reconciles with FAILED rather than silently exceeding
it; the count is unknown (null, shown as nothing) on engines that cannot discriminate scope
(pre-6.8, no `scopeType` capability — never a misleading zero), and is shown as a lower bound
(`≥N`) when the dead-letter scan hit its cap. The note is deliberately job-scoped, lower-bound
phrasing ("not listed here: ≥N failed CMMN jobs", with the reason: this page lists BPMN failures only) — never an exact "N of M" that invites unsound
subtraction against the instance-scoped FAILED chip. The note is **drillable** (Case Inspector
Phase 1): "View jobs" opens a read-only **scope-typed view** of the co-deployed CMMN engine.
It leads with the CMMN case **lane counts** — `ACTIVE / FAILED / COMPLETED / TERMINATED` (there
is **no SUSPENDED lane**: a CMMN case cannot be suspended) — count-only (`size=1`)
historic-case-instance queries per `?state=`, each shown as `—` (unknown) rather than a
misleading `0` if its query degrades; `FAILED` is the distinct cases carrying a dead-letter job.
Below the lanes the **FAILED lane drills** into those CMMN dead-letters — enumerated from the
CMMN-api dead-letter projection (the shared-table rows carrying a case attribution),
bounded/paged/`truncated@N` like every DLQ scan — showing the failing plan-item element,
exception snippet, case instance id, and retries. The whole drawer is gated 6.8+ (a pre-6.8
engine is refused server-side), carries the same `≥` lower-bound honesty as the count on the
FAILED lane, and offers **no corrective action** (CMMN actions are a later phase). Multi-tenant
engines thread `tenantId` through **every** query leg.

**The derivation is falsifiable** (R-L3-01): every status chip offers **"Explain this
status"** — the per-leg evidence (plan shape chosen and why; each engine call's URL, body,
status, duration, `asOf`, cache-hit vs live, truncation; per-flag provenance "hasFailingJobs
⇐ timer-jobs leg, job 8123"). Evidence is re-derived on demand and labeled with both
timestamps — never pretending the original bytes were retained. Served over
`GET /api/instances/{engineId}/{instanceId}/explain-status` (VIEWER, breaker-wrapped) by
re-running the SAME single-instance derivation the vitals chip uses (so the evidence can
never disagree with the chip it explains), the calls captured by a thread-local recorder for
the span of that one derivation. The `failedInSubprocess` finding names the failing
call-activity child and its dead-letter job and **deep-links to that child's Errors & Jobs** —
so a "grid parent ACTIVE vs detail FAILED in subprocess" contradiction is explained on the
chip itself.

## 4. UI structure — three stages, not three panes

The v1.0 IDE-style fixed split (Search | Results | Details) starved the detail surface where
incident time is spent, and landed users on an empty search form (IBM's documented mistake).
Replaced by:

**Main navigation (#870):** the topbar holds one `<nav aria-label="Main">` with the entries
grouped as Operate (Ops log, Find tasks, Task browser, Jobs, Incidents), Browse (Definitions,
Deployments, Cases) and Admin (Housekeeping, Engines, Access, Demand check). The link of the current
page, sub-routes included, carries `aria-current="page"`. An entry the user may not open stays
visible as greyed text with the reason next to it ("needs ADMIN", "needs REGISTRY_ADMIN",
"needs ACCESS_ADMIN"); it is not a link and not a tab stop. An admin-only user sees only the
Admin entries they hold a grant for.
Below 900 px the groups fold behind a Menu button (`aria-expanded`, closes on Escape and on
navigation); reflow only, no phone layout (#932). Below 900 px the search rail stacks above the
results, the Operations bar spans the viewport and a list table scrolls inside its own box; no
page scrolls sideways at 720 px (#957). A Help button in the topbar opens the shortcut
list (also the `?` key), which links the eight tutorials in `docs/tutorials` (#933). The role
label in the identity strip opens a "Your access" panel under the topbar (highest role, role per
engine, the two fleet grants, one line per ladder role) from `GET /api/me`; the landing page
starts with a one-line product description (#934). The shell sets `document.title` to
"<page> — Process Inspector" from the URL on every route change (#935).

**Unknown URL and render errors (#856):** a URL no route matches shows "Page not found"
inside the shell (topbar and omnibox stay) with the path and links to triage and search. A
page that throws shows the app error panel; the root and index routes have it too, so no
route falls back to the router's default error screen.

**Sign-in required (#857):** while the shell asks for sign-in (no session, or a `401` that
is not `reauth-required`) it renders no routed page, engine strip, ops drawer or live
stream, the omnibox reads no engines, and the topbar is inert behind the dialog. A `401`
older than the last successful `GET /api/me` does not count, so a valid sign-in brings the
page back; a later `401` asks again. Unsaved state of the routed page is lost.

### Stage 0 — Triage landing (the default route)
Answers "what is broken, how much, where" in zero keystrokes:
- **Engine health strip** — on every route except home the strip is one line: engine name,
  alarm lanes, unreachable and advice notes; the other lanes, version, throughput and the
  health link are on home only (#953). On home, per engine: badge (environment-colored),
  version, reachability, and job-lane counts (executable / timer / suspended / dead-letter)
  with two derived alarms:
  *oldest executable job age* and *overdue timers* (executor-starvation signals). Throughput
  reads `<current> (typical <reference>)`; typical is the median of the previous seven windows
  of the same length, and without one the tile says "(no typical value yet)" (#996). The card's **health** link opens `/admin/engines/{id}/system`, which
  shows the whole probe result to every role that may list engines (#879): the advisor's
  OK / WARN / CRIT verdict and text, the five job lanes, the two oldest-job ages, overdue
  timers, the probe duration and the last successful probe (kept while the engine is
  unreachable). Table counts on that page still need ADMIN on the engine; when the engine
  answers 404 on `/management/tables` (Flowable 8.1+ without
  `flowable.rest.table-management.enabled=true`) the page says the counts are switched off or
  not offered (`tables-disabled`), any other failed read is listed as unavailable (`tables`).
  **Scope-filtered reads (R-SAFE-17, issue #740):** under `inspector.security.scope-reads-enforced`
  the engine list behind the strip carries only the engines the caller may read (a disabled engine
  in scope still lists greyed); a per-engine read of another engine (`/api/engines/{id}/system`)
  answers the same 403 as every other engine-scoped read, and its full properties/table counts
  need ADMIN on THAT engine (an ADMIN of another engine is refused). Off ⇒ every engine, as before —
  except the full properties/table counts, which need ADMIN on THAT engine with enforcement off too
  (#747: an admin surface, not a read-scope question; the version line stays open).
- **Failures grouped by error class** — dead-letter (and RETRYING-tier) jobs grouped by
  **normalized exception signature**, with counts per engine and per definition version
  ("NPE in TaxCalculator — 312 · orders-prod · v47: 312, v46: 0"). **The signature is a
  normative, versioned contract** (R-SEM-03, **algo v2**): the group's IDENTITY is hashed
  from the job row's own `exceptionMessage` — outermost non-wrapper exception class where the
  message carries one (unwrap one level) + message with UUIDs, hex ≥8, digit runs, quoted
  literals and ISO timestamps replaced by `#`, whitespace collapsed, 200-char cap; persisted
  as `(algoVersion, sha256, sampleRawMessage)`.
  **Stacktrace refinement is display-only and MUST NOT re-key a group.** A representative
  `/exception-stacktrace` is still fetched within `stacktrace-sample-cap` to resolve and show
  the root-cause class, but it never enters the hash. This is normative because refinement is
  budget-bounded and can transiently fail: under v1 it REPLACED the identity, so one root
  cause changed hash whenever a cycle's budget or network luck changed — minting duplicate
  incidents, splitting MTTR, and leaving the retired hash's drill returning zero rows while
  its card still claimed N instances (#270). The accepted cost is that two root causes sharing
  one engine-reported wrapper message group together; that over-merge already applied to every
  group past the sample cap, and is now uniform rather than budget-dependent. It is NOT
  addressed by folding definition or activity into the hash — acks are already keyed
  `(hash, algoVersion, engineId, definitionKey)` and an incident is deliberately one row per
  fleet-wide `(hash, algoVersion)`, so that dimension belongs to the binding layer.
  Acknowledgments, annotations and playbook bindings store the
  algoVersion; a normalizer change bumps it, flags bindings "needs re-binding" (never
  silently rebinds), and must pass the golden corpus (TEST-STRATEGY §4).
  **Drill-through is scope-explicit** (R-SEM-12): each per-version count is its own click
  target, and the resulting filter state is echoed before commit. The group-total click
  carries the signature hash into the Stage-1 search (`signature` URL param → the search
  plan's signature filter) **stamped with the generation it was minted under** (`algo` URL
  param = the card's `algoVersion`, R-SEM-03), so the landing's whole-class scope survives the
  drill and the filter-scope bulk (§7 v1.x #2) becomes the one-action whole-class remediation
  path. **Stale-generation honesty** (#279): a signature filter whose `algo` is not the current
  `ALGO_VERSION` matches no current failure by construction, so the search returns zero rows
  **with an honest reason** (`signatureGeneration` on the search response → an "0 shown — this
  link is from a retired fingerprint generation" empty-state) instead of a silent zero — the
  read-path analogue of the write-path 409 refusal (§7 v1.x #1), degrading rather than refusing.
  An un-versioned legacy `signature` link (a bookmark from before the stamp existed) is treated
  as **assumed-unknown generation, never assumed-current**: it still runs the search (it may
  carry a current hash) but carries the same advisory so a zero result is not misread. Each per-version count
  also offers **bulk-retry-the-group** (§7 v1.x #1) — demoted/warned when the group's
  annotation implies a data fix first (R-SEM-13; the demotion activates with group
  annotations, R-BAU-01 — until then the offer is un-demoted). This is the triage
  centerpiece.
- **Acknowledge** (R-BAU-01): OPERATOR+ (on EVERY engine the group is failing on; the lock
  names every engine where it is missing) can
  acknowledge a group — who + required reason ≥10 + optional ticketId + optional expiry,
  persisted keyed signature × engine × definition KEY with the member-count /
  max-failing-version baselines resolved server-side, audited fail-closed as a config
  event; an un-acknowledge exists under the same rails (reason included). Acknowledging
  mutes the CARD only — engine state is untouched (never the Suspend workaround).
  Acknowledged groups collapse into a labeled "Acknowledged (N)" section — never hidden —
  and **auto-resurface** when the member count grows PAST the acknowledged baseline by a
  threshold (default +20%, `inspector.triage.ack-resurface-threshold-pct`), when a new
  definition version (or engine × definition slice) starts failing, or when the expiry
  passes — badged "GREW SINCE ACK: +45" / "NEW VERSION SINCE ACK" / "ACK EXPIRED". Ack
  state joins the dashboard at render time (the aggregation cache never carries it); a
  normalizer bump orphans old-generation acks ("needs re-binding", never silent).
  Without this the landing rots into alarm fatigue within weeks.
- **Attention ordering** *(v2, research track R1 — backend ★ SHIPPED #353, frontend ★ SHIPPED
  #354, [ALARM-COST-MODEL.md](ALARM-COST-MODEL.md); FLAG-OFF by default)*: error-group cards are
  ordered **count-only (`total DESC`)** — a 300-count known-noisy class outranks an 8-count
  outage of a critical dependency forever. Behind `inspector.triage.attention-ordering`
  (**default false**) they can instead be ordered by a cost-aware attention score
  `A(c) = F · R · S` — arrival frequency × recency × a self-heal demotion consuming the R2 lane
  — served on each card as
  `attention {score, factors, rationale, suggestedAckExpirySeconds?}` with a ONE-SENTENCE
  server-computed rationale ("21 failing · last seen 2 min ago · typically 4 h from first
  sighting to resolve · no self-heal history."). The `M` (historic time-to-resolve) factor is
  **identically 1** and is not an ordering input (post-ship correction, ALARM-COST-MODEL.md §17
  / #399): `medMTTR` is measured from the sampler's first sighting to the operator's resolve
  click, so it contains the operator's own queue wait and is endogenous to the ordering it fed.
  The estimator, its clamp knobs and the `factors.mttr` wire field are all RETAINED as evidence
  — the score simply does not consume them, and no copy may claim resolve time moved a card. **Ordering only — never hides**: no card is filtered,
  acknowledged groups keep their labeled never-hidden collapse and their resurface triggers,
  and section membership is untouched. Every factor degrades to a multiplicative identity when
  its evidence is missing, and ties break on `total DESC` then `signatureHash ASC`, so **with
  no ledger history the ordering is exactly today's count-only ordering** — measured across
  all 21,229 recorded pilot buckets (Kendall τ = 1.0, zero position changes). "Missing evidence"
  now includes **untrustworthy** evidence (post-ship correction, ALARM-COST-MODEL.md §13 F2/F3):
  a class whose whole arrival window was truncated or blind reads `F = 1` (neutral) with
  `factors.arrivalsUnknown` set, rather than the `F = 0` that used to zero the entire score for
  exactly the largest classes on any permanently scan-capped engine; and a class's own FIRST
  occurrence row now counts as the arrival of its whole population, which the delta-only
  aggregate could never see. `F` is also **burst-aware behind a gate** (#365,
  ALARM-COST-MODEL.md §4.1a): a 28-day volume alone cannot tell a class that trickled 100
  arrivals over four weeks from one that took all 100 in the last ten minutes, so when the
  ISA-18.2 flood gate fires (`burst_W ≥ 10`, or `≥ 5` while the previous window itself reached
  10) the SAME arrivals are re-read as `log2(1 + outside_W + 8·burst_W)` — a decomposition, so
  every arrival still counts exactly once, at weight 1 or weight 8 — and the sentence gains
  "spiking: 40 in the last 10 min". Below the onset `F` is byte-identical to the formula above,
  so the no-history guarantee is untouched; a burst window that was truncated or blind reads
  `factors.burstUnknown` and forces the gate OFF ("recent arrival rate unknown"), which can
  suppress a promotion but never cause a demotion. **The self-heal demotion `S` covers only the
  retrying share of a class (#661, ALARM-COST-MODEL.md §4.1c):** `S_eff = 1 − share·(1 − S)`,
  `share = retrying / (retrying + deadLettered)` on trusted counts (else 1) — dead-lettered
  members count in full, reversing #388's option-2 rejection; a partial demotion's rationale
  ends `ranked down for the N retrying only`. The flag ships
  false because the design's numeric data-maturity gate is measured NOT MET (0 of 5 axes);
  flipping it requires re-measuring that gate. **The frontend (#354) renders whatever order it
  is served, never re-sorting Stage-0 cards itself** — the BFF already reorders `errorGroups`
  server-side when the flag is on (`AttentionScoreService#decorate`, ALARM-COST-MODEL.md §11) —
  and shows a visible `AttentionBadge` (`components/AttentionBadge.tsx`) carrying the server's
  rationale VERBATIM as **visible page text on the card face** (post-ship correction, issue
  #374, ALARM-COST-MODEL.md §12.1 — the rationale shipped hover-only in `title` and a measured
  A/B run found 3 of 5 testers picked the wrong, bigger-number card on first glance because
  every visible count on the card face can point at a different class than the one the
  ranking actually favors; only a hover reconciled them, which also fails touch/keyboard-only/
  screen-reader readers). The fixed, generic glossary sentence explaining what the ordering
  mechanism means (not per-card evidence) stays in the pill's `title` AND, since #663, is
  stated ONCE as visible text above the landing's card list together with the gloss that
  "no … history" is the normal state and does not raise or lower a card's rank
  (`AttentionOrderingNote`, shown only when some card carries a score); the badge
  renders nothing when `attention` is absent (the shipped, flag-off, expected-today case). No
  ordering toggle exists or was built — the design specifies none (§3.1/§11 describe a single
  server-computed order, not an operator-facing choice). See §4e below for how this reconciles
  with #352's Incident Ledger self-heal-risk sort.
- **Annotations** (R-BAU-03, v1.x): OPERATOR+ may attach per-signature guidance (≤200 chars
  + runbook URL + optionally one **endorsed verb with conditions** — "Retry, but only after
  15:00"). Rendered on the group card and every member's why-stuck strip; the endorsed verb
  is the highlighted action, others demoted; author/updated-at/expiry; audited.
- **Status counts** per engine × status. ACTIVE/SUSPENDED/COMPLETED come from query totals
  (no row fetch); FAILED and RETRYING are **synthesized** — Flowable has no such instance
  states (§3) — as distinct-instance counts harvested from the same capped failure-lane
  scans that feed the error groups (FAILED = instances holding ≥1 dead-letter job; RETRYING
  = instances with withException jobs and none dead-lettered; FAILED wins a collision).
  The FAILED tile labels itself "instances with a dead-letter job": unlike the grid's FAILED
  filter it does not include parents FAILED "in subprocess" (#630).
  The same dead-letter scan, with no further engine call, also gives `definitionFailures`:
  per engine and definition version, the FAILED instances and the create time of the oldest
  dead-letter job — when that job was created, not the moment it failed (#912). A failed
  engine has no entry; a capped scan is marked by `perEngine.dlqScan` (`truncated@N`) or
  `perEngine.deadletterTruncated` — the latter alone is not enough, it stays false before 6.8.
  Statuses collide by doctrine: a FAILED instance is still inside the ACTIVE total — the
  chips are flag tiers, not a partition. **All Stage 0 counts carry the same
  truncation/lower-bound badges as the grid** (R-SEM-12) — the first number an operator
  anchors on gets the same honesty guarantee as the last.
- **Leak views** (R-BAU-02): curated views *Active · started > 30 days ago*, *Active ·
  started > 90 days ago*, *Suspended · started > 7 days ago*, grouped per definition
  ("vacationRequest: 212 > 30d") — the slow leaks that never enter a failure lane. Age is
  `now − startTime` (the `startedBefore` predicate) for every window; each per-definition
  count is a count-only Stage-0 query (never the grid-search plan) and carries the same
  truncation/lower-bound badge as the grid (R-SEM-12). Each count is a deep link that
  replays the exact Stage-1 search it was measured against (URL primacy). Curated-view
  honesty rule (R-SEM-05): **no system view may ship whose predicate the REST API cannot
  evaluate faithfully** — Flowable records no suspension timestamp, so the suspended view
  is defined against **start time** ("currently suspended AND started > 7d ago", the same
  honest scoping as the *Suspended > 24h (by start time)* saved view) and its label says
  exactly that, never implying time-since-suspension. The zero state names both periods and
  the time of the check (#996).
- **Alarm thresholds** (R-NFR-04, per-engine overridable): oldest executable job >5 min
  warn / >15 min crit; overdue timer = past due >60 s, any = warn, >100 = crit; probe 30 s
  with 2-fail/1-success flap damping.
- **Recent operations** — tail of the audit log.
- **Saved views** — curated system views ship with the product: *Failed (all engines)*,
  *Failed in the last hour* (by failure time, never instance start), *Suspended > 24h (by
  start time)* (R-SEM-05: no suspension timestamp exists, so the predicate is `startedBefore`
  and the name says so), *Started in the last hour*. A view is a named URL search string —
  clicking replays the exact Stage 1 state; relative windows materialize minute-floored at
  render. User-named views render beside them (saved from the Stage 1 rail, same-name
  replace, deletable here and on the search page). **Recent searches**: the last 10 uniquely-parameterized searches
  that executed successfully, newest first, with a generated criteria label — shown here and
  in the Stage 1 zero state. Both persist **per user in the BFF** (v2/M4, `saved_view` /
  `recent_search`, keyed to the authenticated user so they follow the user across browsers); a
  one-time client backfill migrates any pre-v2 localStorage entries on first authenticated load.
- **Short-lived cache (thundering-herd protection)**: the triage aggregations (job-lane
  counts, error groups, status counts) are cached at the BFF for **~15–30 seconds** —
  ten engineers opening the dashboard during a P1 must produce one round of engine
  queries, not ten. The "as of" stamp shows the cache age; Refresh bypasses it (rate-limited).

### Stage 1 — Search + results
- Collapsible filter rail; collapses to chips once a search runs; the results grid gets the
  full width. The **entire search state is URL-encoded** — shareable links are an incident
  primitive, not a hardening feature.
- An **all-blank submit is impossible by construction** (#246): whenever the form would
  encode to an empty search (which fires no request and is indistinguishable from the
  pre-search zero state), the Search button is disabled-with-reason — short visible line +
  full-title explanation, same pattern as Refresh and inactive-engine rows. Blankness is
  defined by the URL codec, not a field list: any state that encodes a param (a lone engine
  tick, status, or non-default sort) keeps the button live, because it runs a real search.
- Below the form: the **compiled-criteria echo** + **"copy as cURL"** against `/api/search`
  (makes the AND-between-categories / OR-within rule visible; teaches the API; replaces a
  query language, which Flowable's query REST cannot honestly execute — rejected, §11).
- Grid: AG Grid; default column order (#954): Open, Status (chip + badges), Definition +
  **version**, Current Activity / Error snippet, **Failure Time**, Engine (env-colored badge),
  Protected, Process ID, Business Key, Start Time; plus the notes marker. With a definition key
  filter an ACTIVE row shows its open user task ("Income verification (kermit)", #891), from one
  task query per engine capped at the engine's page size; past the cap the cell stays empty, and an
  empty cell never claims that nothing is open. Snapshot header:
  "as of 14:32:05 · Refresh"; auto-refresh is
  opt-in and **suspends while rows are selected**.
- Partial results: slim amber banner ("2 of 3 engines · billing-prod: timeout [Retry]");
  per-engine fetched/total chips; any count produced under an engine error or truncation is
  labeled a **lower bound**. A chip's phrasing depends on WHY the engine is still short of its
  total (#273 — routine overflow and a walled lane must never read identically): routine
  ("orders-prod 138 of 2,410 fetched so far — Load more fetches the rest") points at the button
  below the grid, since clicking it keeps closing the gap; a lane that hit its OWN deep-paging
  depth cap escalates instead ("engine-a 642 of 1,850 fetched — reached the paging depth on this
  engine; Load more can't reach the rest — narrow your filter"), bold + warning-toned like
  `DepthWallNote`, since no amount of further paging will ever close that gap. Once every lane
  has genuinely drained (not the depth wall) after at least one "Load more" click, the button is
  replaced by a positive terminal note ("Showing all 2,548 results") — the region never just
  silently vanishes, and the button never stays clickable-but-dead.

### Stage 2 — Instance detail: a full-page, deep-linkable route
`/inspect/{engineId}/{id}` from M3, not M6. **Deep links are tab-aware**
(`?tab=timeline`, plus tab-specific anchors like a selected job) — "look at the timeline
gap here: [link]" is the ticket-handover primitive.
- **Vitals header** (no tab, no click): definition + version, engine badge (env color),
  status chip + badges, business key, started/duration, current activity — and when
  FAILED/FAILING, the **"why stuck" strip**: exception first line, with the root-cause class and
  the deepest "Caused by" line of the newest failed job's stacktrace when the engine still
  serves it (one extra read, best-effort; display only, never the signature hash), retries state ("3/3
  exhausted" or "attempt 2 of 3, next retry 14:35"), failing activity, stacktrace expander.
  With dead-letter jobs the strip carries the retry itself: one job → **Retry failed job**,
  the Errors & Jobs tab's tier-0 retry with the same gate (greyed with the reason for a role
  below RESPONDER or a read-only engine; two-step on prod), which opens that tab so its
  outcome line shows; several jobs → **Retry failed jobs (n)…**, which only opens the tab —
  it never picks a job.
  When suspended (#996): who suspended it and when, from this tool's audit log; without a row it
  says that this tool has no record of it and that the engine does not record who did it. When a
  confirmed activate is the newest row, it names that activate and says that this tool has no
  record of the present suspension; an unconfirmed activate does not lift a suspend.
  When waiting: **what it waits for** (message/signal subscription name, timer due date).
  An ACTIVE instance folds current activity and waits into one **"Waiting on"** line, one
  entry per thing: `user task 'Income verification' · held by kermit · since …` (assignee or
  "unassigned"; several open tasks are counted), `timer at 'Cooling-off' · due …`,
  `message 'x'` / `signal 'x'`, `called process 'x'`, `external worker 'x'`. The holder
  comes from the Tasks segment, fetched for the header only when a user task is current
  and never awaited (the line shows without the holder until it arrives).
- **Diagram first** (top half, read-only bpmn-js from M3): token markers on active
  activities, red badge on dead-letter activities, synchronized selection with the tabs.
  **Collapsible** via a header toggle (state persisted): a small process leaves the fixed-
  height canvas mostly empty, so folding it hands the reclaimed height to the tabs below; a
  tab's "show on diagram" auto-unfolds it.
- **Layout guarantee**: the detail page scrolls as one page; the diagram canvas height is bounded
  (`clamp(220px, 38vh, 480px)`) and the tab panel never shrinks below 240 px or becomes a
  collapsing inner scroller, at any viewport size.
- **Diagram canvas ergonomics** (every bpmn-js mount — instance, definition, change-state
  picker, mapping canvases; #673): the first fit is **centred**; a toolbar of text buttons
  (**Fit · + Zoom in · − Zoom out · Full screen**, the last only where the Fullscreen API
  exists) names the Ctrl+wheel zoom / drag pan; a **legend** lists only the marker kinds on
  the canvas (same outline style + glyph, none when unmarked); selecting an activity scrolls
  only when it is not fully in view; a marker change repaints the live canvas — no
  re-import, pan/zoom kept.
- **Drill-down** (every bpmn-js mount): a **collapsed embedded sub-process** opens on its own
  plane through the ↘ button on its box; breadcrumbs at the top left lead back, and each plane
  is fitted when it opens. Markers, badges and the route are drawn on every plane. The box
  shows the **worst state of the steps inside it**, nested boxes included: failed (`⚠`,
  *dead-letter job inside this sub-process*), then active, then completed — the engine itself
  reports such a box only as active. Selecting a step that is on another plane opens that plane
  first. The failure banner (failing activity) and the "Waiting on" line (each current step)
  carry a **show … on diagram** button, so a failed or waiting step is one click away.
  On the instance diagram a **call activity** that started a child instance carries a `↗` link
  to it — to the Hierarchy tab when it started several; the child's header links back
  ("Called by"). The link comes from the timeline read; the Timeline and Hierarchy tabs are its
  textual twins.
- **Execution overlay** (instance diagram and change-state picker; #677): fed by the same
  timeline read (loaded with the page), the canvas shows the **route taken** (each traversed
  sequence flow, `×N` when taken more than once), **completed** nodes (ended and continued,
  or an end event), **armed-not-taken** nodes (ended without continuing — the losing
  catch events of an event-based gateway), and a **duration badge** per node (≥ 1 ms; the
  slowest completed node of two or more says `slowest` — never an armed one). Active and dead-letter markers win on the same
  node. A truncated or capped timeline shows a "Route incomplete" badge on the diagram —
  never a route that silently stops. A timeline with **no `sequenceFlow` row at all** while
  a start event ended (Flowable 6.3 records no flow rows; #729) is not read as
  armed-not-taken: every ended node is completed, no route is drawn, and a text notice says
  this engine version does not record the route taken. A failed or pending timeline leaves the diagram
  without the overlay. A **Path on / off** toolbar control (not persisted) shows the plain
  model.
- **Tabs**: Variables · Errors & Jobs · Tasks · Participants · Executions · Decisions · Hierarchy · Timeline · Audit & Notes —
  each lazy-loaded (IBM's slow-detail lesson).
  - **Variables** — a **typed variable ledger, never a raw JSON dump** (the Flowable
    Control anti-pattern; R-UXQ-13). Rows: name · plain-language type chip (text / number /
    yes-no / date / structured / empty / Java object — the engine term lives in the
    glossary tooltip) · typed value preview · scope · last-modified. Grouping: **"Case data
    (process scope)"** open by default; execution-local variables grouped per execution
    node ("Step-local: *Validate line item*, instance 3 of 12" — multi-instance loop
    variables live there), auto-expanded when navigated in from the diagram selection; a
    local variable shadowing a process-scope name is badged *"overrides case-level value"*.
    Per-type rendering: dates per R-UXQ-03; null explicit (*"(no value / null)"* — never
    blank); booleans as words (*"No (false)"* — never a toggle glyph); structured/json as a
    summary (*"object · 14 fields · 2.1 KiB"*) expanding to a **lazy, virtualized read-only
    tree** — no main-thread parse of multi-MiB documents. Editing per **§4a**. Serializable
    Java objects read-only with an explaining tooltip **plus a "what to do instead" path**
    (copy value, copy-for-ticket pre-filled for the owning dev team) — the row must read
    intentionally locked, never broken (REST cannot round-trip serializables safely).
    A **secret-named** variable (R-AUD-11) renders the distinct state *"hidden — secret-named"*
    (text, not colour alone) with its type chip kept, no value, no size and no copy-raw; the
    per-tab raw-JSON export dumps the same masked form.
    **Size safeguards**: variable values are capped at a byte
    threshold in list responses (truncated preview + "load full value" on demand) — a huge
    JSON payload or base64 blob must crash neither the browser nor the engine; the same cap
    applies to the sibling diff (§5.2), which diffs the truncated projections and flags
    "values differ beyond preview" rather than fetching two blobs. Raw-JSON download per
    row and per tab stays (R-L3-03): **raw text is the escape hatch, never the
    presentation**.
  - **Errors & Jobs** — Flowable's **four job lanes kept distinct** (executable / timer /
    suspended / dead-letter): the lane IS the diagnosis. Per-job: retries, create time,
    exception (stacktrace fetched on expand), and the verbs (§5).
  - **Tasks** — the instance's user tasks, **completed AND open in one ledger**: task name
    + activity id, derived state (ACTIVE / SUSPENDED / COMPLETED — suspension read live,
    never trusted from history), live assignee/owner, created / due / completed times with
    duration. Historic-first (an open task is a historic row without an end time) unioned
    with the runtime rows, so an engine with dialed-down task history still shows its open
    tasks; list truncation carries the engine-exact total. An open unassigned task names its
    candidate users and groups, or says "No candidate user or group is set on this task."; a
    failed read of them says "Candidates unavailable: …" (#992). Complete/reassign verbs per §5.
  - **Hierarchy** — call-activity parent/child tree (both directions); child failures
    surface here and on the parent's status. Tree resolution has a **max-depth limit**
    (default 10) with an explicit "depth limit reached — expand further" affordance —
    a deeply nested or looping call-activity structure must not recurse the BFF or the UI
    into the ground. **Breadth is capped too** (R-SEM-19): max 50 children rendered per
    node ("+9,950 more — not shown [load next 50]") — a parallel multi-instance call
    activity can spawn 10,000 children, and a 10,000-node tree locks the browser thread.
    The BFF's roll-up scan uses count-only queries beyond the render cap; counts stay
    exact, rendering stays bounded, and capped breadth carries the standard lower-bound
    labeling on any derived aggregate.
  - **Timeline** — historic activity instances as duration bars. A call-activity bar nests
    the called instance's own activities as a **sub-lane**, recursed under the same caps as
    the Hierarchy tab (depth 10, breadth 50/node, global node budget; `calledProcessInstanceId`
    cycle-guarded) — a node whose sub-lane was truncated by any cap carries a single truncation
    flag so the UI can render the lower-bound warning. A failing/unfinished node is annotated
    with its **live job state** (`FAILED` = a dead-letter job is parked on it, `RETRYING` = a
    failing job with retries remaining), joined from the runtime job lanes. Because a
    dead-lettered **async** activity's history row is rolled back with the failed transaction,
    that node is **synthesized from the live job lanes** rather than read from history —
    otherwise the failure would be invisible on the timeline. (Per-retry gaps are not
    reconstructable from Flowable history — not promised.)
    Durations print at millisecond precision (`143 ms`, `1.4 s`, `2 m 5 s`), bar length is the
    row's share of the instance's elapsed span (parallel rows may exceed 100 % together), and
    `sequenceFlow` rows are folded by default behind a Steps / Steps + flows segmented control
    that states the hidden count (choice not persisted).
  - **Audit & Notes** — this instance's action history (who/what/when/outcome, old values
    for variable edits, reasons) + free-text notes ("do NOT retry — double-books; tax-service
    fix ETA 9am"). The handover surface.
- **"Copy for ticket"** button: composite ID, definition+version, status, error class,
  exception first line, deepest cause (when it says more than that line), failing activity,
  failure time, latest note, last actions, deep link — one click, plain text. The note (first
  300 characters, author, time) and one line with the last three actions (name, outcome, actor,
  time) are read on the click, and a failed read is said in the text (R-AUD-06, #999). Payloads,
  engine answers and typed reasons stay out, and so does the reveal of a masked value. The text
  is then shown under the buttons; when the browser refuses the clipboard, it can be selected
  there.
- **External telemetry links**: workflow state is half the incident picture; APM/logs are
  the other half. Each engine's registry entry may configure a **telemetry URL template** for
  logs (Kibana/Datadog/Splunk/Grafana) and a second **trace URL template** (Tempo/Jaeger/APM),
  both with `{processInstanceId}` (short: `{instanceId}`), `{executionId}`, `{businessKey}`,
  `{failureTime}`, `{from}` and `{to}` placeholders; the vitals header renders "open logs" and
  "open traces" deep links from them. `{from}`/`{to}` are the failure time minus and plus 15
  minutes, as UTC ISO-8601 instants, and are empty when the instance has no failure time.
  Absent template → no link (never a broken guess). Both are editable in the engine admin form.
- **Compare with sibling** (v1.x, §5.2): from a failed instance, one click diffs it against
  a successful instance of the same definition version.
- **Disabled ≠ removed** (#248): the detail route of a registered-but-`disabled` engine
  renders normally — the read surface resolves past a disable, exactly like the Audit &
  Notes display always did — with an informational "disabled, not removed" banner naming
  the state and its consequences (readable here; excluded from search; no actions until
  re-enabled). Only a genuinely unregistered engine id gets the "Unknown engine" banner;
  the two claims never co-render.

#### Stage 2 — CMMN case detail: the polymorphic sibling route (Case Inspector Phase 2)
A co-deployed **CMMN case** gets its own read-only, deep-linkable Stage-2 route
**`/case/{engineId}/{caseInstanceId}`** — reached from the Phase-1 out-of-scope scope drawer (each
FAILED job's case is now a link) and the omnibox CMMN-case match. It mirrors the BPMN detail:
- **Vitals header** — case type (key/name/version), engine env badge, state chip
  (ACTIVE / COMPLETED / TERMINATED — **no SUSPENDED**, a case cannot suspend), business key,
  started/ended, and a "why stuck" strip when a plan item has dead-lettered (failing element +
  first exception). A `superProcessInstanceId` shows the calling BPMN process (id only).
- **Diagram first** — a read-only **`cmmn-js`** canvas with plan-item markers (active plan items
  highlighted, dead-lettered plan items badged). A case definition deployed **without graphical
  notation** renders an explicit no-layout state, never a blank box (`cmmn-js` does not auto-lay
  out). The bpmn.io watermark is untouched (R-GOV-05; the build guard now covers `cmmn-js` too).
- **Plan-item timeline** — the CMMN analog of the activity timeline: each plan item as a row with
  its lifecycle state and a live-job badge (`FAILED` = dead-letter parked, `RETRYING` = failing
  with retries), pattern + text never hue-only (§10a); stage children nest. **Runtime-only** on
  Flowable 6.8 (no historic plan-item REST API) — an ended case shows an honest "unavailable"
  state rather than a fabricated empty timeline.

Read-only in this phase (CMMN corrective actions are a later phase); gated to Flowable **6.8+**
(6.3 is dead-letter-blind and stateless on the CMMN context). Full design + wire provenance:
[docs/CMMN-CASE-DETAIL-PHASE-2.md](CMMN-CASE-DETAIL-PHASE-2.md).

### 4a. The variable editor — form first, source available (R-UXQ-13)

**One shared surface** — an editor producing a typed *change-set* plus **one** verification
screen rendering it — reused verbatim by edit-variable (change-set of one),
complete-task-with-data and rerun-with-overrides (change-sets of many). The arc follows the
IBM Business Process Choreographer precedent (form → source → verify → confirm), modernized.
Design stance: **the operator edits a value, never a payload** — the form is the product,
source mode is a labeled power tool, verification is where a tired human catches the mistake
the form couldn't prevent.

- **Entry** — per-row pencil: always visible, keyboard-focusable, never hover-only;
  greyed-with-reason when gated (role below OPERATOR / serializable type / read-only engine /
  completed instance / breaker open). Opens an **inline panel** under the row — not a modal
  (the surrounding ledger and vitals stay visible); the panel header restates the target
  (env band, engine badge, business key, instance ID) so the wrong-instance error dies here.
  Opening **forces the full-value fetch first** — a truncated projection is never editable.
  The old value stays visible above the input throughout. **Scope-aware (M4):** both
  process-scope and execution-local ("step-local") rows are editable — a local row scopes the
  full-value fetch, the CAS pre-check and the write to its owning execution (`scope=local`),
  never the case-wide value; the header, verify sentence and a fixed-order warning line all
  say "step-local", and a same-named case variable is left untouched.
  **Execution ownership (#756):** every route that names an `executionId` — the step-local
  read (`GET …/variables/{name}?executionId=`), the audited reveal, `edit-variable`,
  `unstick-event` and the decision audit (`GET …/decisions/{decisionExecutionId}/audit`, owner =
  the DMN row's `instanceId`) — first re-reads the execution and refuses one whose `processInstanceId` is
  not the instance in the path: 400 `execution-instance-mismatch`, before its value is read
  and before any engine write (Flowable itself answers `/runtime/executions/{id}/…` for any
  execution). So a protected instance (R-SAFE-05) cannot be edited through its execution id
  under an unprotected instance's path, and no value or audit row is attributed to the wrong
  instance. The verbs refuse pre-flight like every guard (nothing happened) and, unlike the other
  pre-flight refusals, **audit this one** (#773): a `failed` row — actor, engine, the path instance,
  the verb, the foreign `executionId`, reason code `execution-instance-mismatch` — and never a
  variable value; the reveal audits it the same way. A bad-input, gone or capability refusal stays
  unaudited, so the trail does not fill with typos. If that one row cannot be written, the refusal
  is still returned (nothing was sent to the engine, so no mutation went unaudited).
- **Form mode (default) — typed widgets**: *number* with per-subtype range validation and a
  live parsed echo (*"will be stored as integer 42"* — the echo IS the contract); *boolean*
  as a True/False segmented control (**never a toggle** — toggles read as immediate-effect,
  and nothing applies before confirm); *date* with the **timezone-honesty block** (dual
  readout: wall-clock in the operator's zone **and** the exact UTC ISO-8601 string that will
  be sent; offset-less input rejected); *text* with visible leading/trailing whitespace and
  no autocorrect; clearing a value is an explicit **"empty text" vs "no value (null)"**
  choice — never inferred from an empty input.
- **Type lock** — the declared engine type is locked by default; changing it requires an
  explicit per-edit-session unlock behind a warning (*"downstream gateways/scripts may
  depend on this type — text `"42"` and number `42` behave differently"*) and renders as its
  **own amber callout at verification**, never buried in the value diff. Silent type
  coercion (string-ifying a number because a widget was lazy) is a review-blocking defect;
  the lock applies in source mode too.
- **JSON in form mode — leaf edits only**: the same tree as the read view with editable
  leaves (each leaf gets the scalar widget for its JSON type); the dominant task ("flip
  `paymentRetry.enabled`") is a two-click leaf edit that never shows the operator a brace.
  Structural changes (add/remove keys, insert/delete/reorder array items, replace subtrees)
  require source mode — deliberately. Multiple leaf edits stage into one change, rendered
  as path lines (`retryPolicy.maxAttempts: 3 → 5`).
- **Source mode — json variables only, opt-in**: a persistent `Form | Source` segmented
  switch inside the panel (labeled, never icon-only); source is visually unmistakable
  (mono, *"SOURCE — exact typed payload"* band). Lazy-loaded editor chunk (§10). Form→Source
  serializes the staged state losslessly; Source→Form is **blocked while the buffer is
  invalid** — the form never renders a lie about what source contains. Proceeding is gated
  on **parse** (error with line/col) **+ type check** (against the lock) **+ byte-size
  pre-flight** (warn >256 KiB; hard-block >5 MiB = the write cap). One-time note: saving
  re-serializes — the review compares *values*, not formatting. Scalars get no source
  editing; their technical view is the exact-request expander at verification.
- **Verification — the one modal in the flow, user-initiated** (fits R-UXQ-06). Top to
  bottom: env band + target restatement; the **generated plain-language sentence** —
  *"Change **orderTotal** from **0** to **149.90** (number, applies to the whole case) on
  **order-4711** in **billing-prod (PROD)**"* — produced from the **same request object** as
  the payload, so sentence and payload can never disagree. Diff: scalars as Current → After
  panes; json as a **structural path diff** (*"1 of 40 fields changes: `shipping.cost`
  0 → 12.50 — the other 39 are unchanged"*), never a wall-of-text diff; re-serialization
  formatting noise (key order, whitespace) never appears as a change; a collapsed raw-text
  diff expander serves power users. Warning lines in fixed order when applicable: type
  change · execution-local scope · PROD. Byte-size delta shown; **freshness re-check on
  open** (*"server value re-checked — unchanged since you loaded it"*; if stale: blocked
  with attribution and reload as the only forward path). Reversibility framing:
  `RECOVERABLE` — *"the old value is kept in the audit trail"*. Collapsed **"exact
  request"** expander: the typed payload verbatim, real target IDs (processInstanceId vs
  executionId), the CAS precondition, copy-as-engine-cURL (`$ENGINE_CRED`). Reason field per
  §6 tier rules. The confirm button **restates the change** (*"Change `orderTotal` from 0 to
  149.90 on order-4711"*) — never "Confirm"; cancel-focused; Enter never submits; diff
  semantics never color-only (glyph + label per R-UXQ-01).
- **Dispatch & outcome** — the write is compare-and-set (R-SEM-09). A CAS conflict
  **replaces** the confirm content (no error toast): three values — the value you started
  from, your new value, the engine's current value — with attribution from audit (*"changed
  40 s ago by k.meier"*), framed as protection (*"nothing was overwritten"*); forward paths
  are **"start over from the current value"** or cancel — there is **no overwrite-anyway
  button**. No optimistic UI: the ledger re-renders only from re-fetched server truth (2 s
  "updated" highlight). Success = delta toast + audit link + the **offered, never automatic**
  follow-on *"Retry the failed job?"* (the #1 incident sequence, §5.1). Timeout ⇒ UNKNOWN +
  Verify-now (R-SAFE-09); mutations are never auto-retried.
- **Banned outright** (review-blocking, complements §11): raw JSON as the default
  presentation of any variable or of the tab; editing a whole document to change one field;
  last-write-wins; optimistic variable updates; toggle-styled booleans; hover-only or
  hidden edit affordances; "best effort" serializable editing (no hex view, no base64
  paste); timezone-ambiguous date editing; editing a truncated projection; eager full-blob
  fetch or un-virtualized rendering; bundling the source editor eagerly.

**Same stance in the migration mapping editor (#498, §5 "Migrate instance").** The form is
the table (source → target selects, keyboard-operable) and the **Diagrams** mode: source
definition left, target right, two read-only bpmn-js viewers; a click selects the pair's
source/target — the same selection the table's pair selects hold — and **Add to map** feeds
the same pair list. Fan-out and fan-in are accepted; a pair that would make a many-to-many
component is refused on the spot with the reason. Pre-check findings sit on the source canvas
as glyph + stroke + label (✖ blocker, ! warning; ↦ mapped), never hue alone. The source
power tool is expert JSON with reset-to-generated. The client only *proposes* the mapping —
the BFF re-validates it and rebuilds the wire document shown in "exact engine request".

### The omnibox
A global input **pinned in the header on every stage** that accepts a paste of anything:
process-instance ID, execution ID, task ID, job ID, composite `engine:id`, or business key —
resolved in that order across all engines. The most common 3am entry ("I have *something*
from a log") gets one box. **Resolution semantics** (R-SEM-04): exactly one match → navigate
to detail; more than one (any mix of kinds/engines — IDs are only engine-unique) →
disambiguation list (kind, engine badge, status chip), never auto-navigate; business key →
always a pre-filtered search (hierarchy-aware; root vs child rows marked); any engine
unreachable → "resolved against N of M engines" banner; zero hits → two ways on
first (#871, #998): as the main action a link to the search with the text as **business key
contains**, and up to five links to the search for a process definition whose key or name
contains the text (case ignored; an exact key is offered alone); below them the explicit
"No ID and no whole business key matches “…” on any reachable engine" and the line naming the
engines. The definitions come from one cached `GET /api/definitions?latestOnly=true`, read
only for this not-found state and matched in the browser, so it works the same on every
engine version; when that list was capped or an engine did not answer, the panel says these
are the first matches only. When no BPMN kind matches on a scope-capable engine
(Flowable ≥ 6.8), a co-deployed **CMMN case** with that id is surfaced as a read-only
`CMMN_CASE` row that **navigates to its Stage-2 detail** (`/case/{engineId}/{caseId}`, §4 Stage 2,
"open the read-only case detail") rather than a false not-found — a pasted Case id from the
out-of-scope drawer must be answered truthfully (do-no-harm / never-lie). The row carries no
`compositeId`/`processInstanceId` (a case is not a process instance), so the route is built from
the engine id and the matched case id. Older engines can't discriminate scope, so a CMMN case is
never *claimed* there; the honest not-found stands. **⌘K / Ctrl+K** focuses the box from
any page, including a text field; Esc returns focus to the element that had it. `?` (outside
a field) opens a shortcut list generated from the same binding table the handler uses.

Detail routes render a breadcrumb from the URL plus the loaded payload (`nav` labelled
Breadcrumb, current page `aria-current="page"`). The current segment is not a link, so
`?tab=` stays. Engine links use the search codec's `engines` param. Definition and version
link to `/definitions/{engineId}/{key}/versions` and a version-scoped search. Case detail
is Cases › engine › case (Cases links to `/cases`). Admin engines is Admin › Engines. There is no per-engine admin route.

### 4b. Registry administration — runtime engine lifecycle *(v2)*

A dedicated admin surface (`/admin/engines`, REGISTRY_ADMIN only, **greyed-never-hidden**
in the nav with the reason for everyone else) that moves the engine registry from a
YAML-edit-plus-redeploy to runtime CRUD: onboard a newly-stood-up engine, retire a
decommissioned one, flip read-write↔read-only, or tune a per-engine cap / alarm threshold /
`password-ref` **without a deploy**. The registry moves from `application.yml` to a DB table —
the same "BFF is now stateful" arc as Saved Views (v2/M4) — DB-authoritative once seeded,
with YAML as the one-time bootstrap seed and a `registry.source: config` pin for air-gapped
deploys. **Authoritative design + panel: [REGISTRY-CRUD.md](REGISTRY-CRUD.md).**

The load-bearing constraint (why it is gated to v2): an engine entry is a base-URL the BFF
will dial, so runtime CRUD is an **SSRF surface** aimed by the credential-vault BFF
(R-OPS-07). The guardrails — most of the feature's cost — are, per R-OPS-13/R-OPS-15/R-SAFE-13:
- **Trust is earned, not asserted.** An added engine is born DRAFT + read-only, probed with
  **read-only** calls (version + capabilities — never a mutating call), and cannot be enabled
  read-write until a human confirms a good probe. On prod that flip is four-eyes (R-SAFE-08) +
  typed token. Lifecycle: DRAFT → PROBED/PROBE_FAILED → ACTIVE → DISABLED → REMOVED. A re-probe ("Test connection") of an ACTIVE or DISABLED engine records its outcome but never moves the lifecycle (#609).
- **The base-URL is validated resolve-then-pin** against a **deploy-config egress allowlist**
  (never editable in-app) with a loopback/link-local/private/metadata (`169.254.169.254`)
  denylist — closing DNS-rebinding, not just check-then-connect. Rejections name the rule and
  the next move (R-UXQ-05), never a bare "denied".
- **Secrets stay env-refs** (iron rule): the DB stores the `password-ref` *name*, never a
  value; the UI shows the ref name + a **presence** indicator ("`ENGINE_X_PASSWORD`: present ✓
  / not in this deployment ✗") so a missing secret is a pre-enable failure, not a first-call
  surprise. `oauth2-client-credentials` and `custom-header` are the same rule: token URL, client
  id, header name, and secret-ref names only. The access token and header value are never stored,
  logged, or returned. A read 401 refreshes the client-credentials token once; a mutation is not
  retried.
- **REGISTRY_ADMIN** is a fleet-level grant orthogonal to the VIEWER→ADMIN ladder — per-engine
  ADMIN does **not** confer it, and break-glass (R-SAFE-11) does **not** grant it (an IdP
  outage is no reason to repoint the vault). Every write is **audited fail-closed** like a
  tier-3 verb (before/after config; secret refs redacted-by-name). `id` is immutable forever
  (composite-ID key); delete is a soft tombstone so audit/notes/saved-view references still
  resolve "removed engine `<id>`" (R-SEM-17).

Zero-states (R-UXQ-04): no-engines → an actionable "Add your first engine"; config-pinned →
a read-only registry labelled "CRUD disabled (registry source = config)".

### 4c. Access administration — the group→scope mapping *(v2)*

A dedicated admin surface (`/admin/access`, **`ACCESS_ADMIN`** only, **greyed-never-hidden**)
that moves the BFF-owned group→scope mapping (R-SAFE-12) from a mounted YAML file to runtime
CRUD: grant a colleague RESPONDER-on-`orders-prod` mid-incident from a screen — change-audited —
instead of SSHing to edit a mounted volume. The mapping moves file→DB (`group_scope_grant` +
`group_fleet_grant`), **DB-authoritative once seeded**, with the mounted YAML as the one-time seed
and an `inspector.security.mapping-source: file|db` pin for air-gapped deploys. This also finally
wires OIDC for real (Entra ID pilot / Keycloak), hardens the session + transport posture
(R-SAFE-07/R-OPS-16), and builds break-glass (R-SAFE-06/11). **Authoritative design + panel:
[IDP-SECURITY.md](IDP-SECURITY.md).**

The load-bearing constraint (why it is gated to v2): **the mapping is the single most privileged
store in the tool** — a row can grant ADMIN-global or `REGISTRY_ADMIN` (repoint the credential
vault) to any IdP group, so editing it is higher-privilege than any tier-3 verb. The guardrails —
most of the feature's cost, per R-SAFE-14/R-SAFE-15/R-GOV-06:
- **`ACCESS_ADMIN` is the apex orthogonal fleet grant** — it administers the mapping incl. the
  assignment of `REGISTRY_ADMIN` and of `ACCESS_ADMIN` itself. Per-engine ADMIN and `REGISTRY_ADMIN`
  do **not** confer it; break-glass does **not** grant it. Checked by `rbac.canAdministerAccess`.
- **Four-eyes on effective-grant widening** — computed on the resolved grant set: any self-widen,
  **any** grant of role ≥ OPERATOR wildcarded to `*` engines/tenants, **any** fleet-grant create,
  **and** fleet-grant **removal** (removing the other apex admins is a control-plane takeover, not a
  fail-safe narrowing) all need a second approver (∉ the affected group, ≠ proposer, freshly
  re-authenticated); a **≥2-independent-`ACCESS_ADMIN` invariant** and a security-alert on every
  apex change back it up. An `INSPECTOR_ACCESS_ADMIN_GROUP` env grant is the always-available
  lock-out floor.
- **Identity can't go stale on the dangerous verbs.** OIDC groups are re-evaluated within a bounded
  window; tier-3 verbs + bulk + every mapping write force a fresh re-authentication (challenge →
  re-auth → replay, never after the confirm token is typed) and resolve grants from the re-authed
  principal. Sessions are capped (12 h idle / 24 h absolute), fixation-protected, cookies
  `HttpOnly; Secure; SameSite=Lax`. **The live authorization gate fails closed** (an unknown verb
  path is never authorized-by-default).
- **Break-glass** (built): a sealed local ADMIN account on a distinct `/break-glass` chain that
  works when the IdP is down, reachable via a directly-known URL (RUNBOOK §4) — a plain, JS-free
  HTML form the BFF itself serves (no SPA load required: every non-`/api` path is
  `authenticated()`, so the SPA can never load pre-auth, and there is no observable
  "IdP-unreachable" event it could react to even if it could). 4 h, ADMIN-global but never a fleet
  grant, loud + reason-on-every-verb; its audit degrades to a local tamper-evident file sink when
  Postgres is also down.

Zero-states (R-UXQ-04): no eligible four-eyes approver → "recover via the file-pin"; config-pinned →
"CRUD disabled (mapping source = file)"; IdP unreachable → the break-glass door.

### 4d. Person task search — "what is this person sitting on?" *(v1.x #6 follow-up, #99)*

A dedicated route (`/tasks`, VIEWER floor, no new role tier) that answers the operator question
the Tasks tab could not: not "what tasks does THIS instance have" but "what OPEN tasks does THIS
PERSON have, across every engine" — the "Bob is on vacation" query. Search state lives in the URL
(`?person=`), mirroring Stage 1's shareable-link convention.

- **Two legs per engine, fanned out the same way as Stage 1 search**: every OPEN task directly
  **assigned** to the person, plus every OPEN task they could **claim** via a candidate-user/group
  link — deduplicated by task id (a directly-assigned task never double-counts as a claimable
  one). An unreachable engine degrades to a labeled entry on the per-engine envelope; the search
  still answers with whatever engines responded (ARCH §2.2 partial-results contract, reused
  verbatim).
- **Feeds the EXISTING reassign / return-to-team verbs unchanged** (§5 verb table below) — this
  page only finds the targets; each row's action button opens the same modal the instance Tasks
  tab uses, gated by the same tier-1/OPERATOR floor and reason discipline.
- **Non-goal (still unscheduled):** group-membership-aware candidate resolution beyond what the
  engine's own `candidateUser` query answers, and a saved/pinned "my team" roster — this ships as
  a plain one-person-at-a-time lookup.
- **Jobs** (`/jobs`, `GET /api/jobs`, #515) lists jobs across engines, earliest due
  date first, 20 per page. "Load more jobs" goes on behind the last job taken from each engine; the
  page says how many of the jobs it shows, and names a capped or unread engine as a lower bound
  until every job is read (#980). A job without a due date counts as due now. The history lane has
  no due dates and is ordered by job id. The engines give jobs with equal due dates no fixed order
  and jobs move while the list is open, so a job can be missing between two pages: then the page
  shows fewer jobs than it counts. One engine is paged to its `deep-paging-max-depth`. The filters live in the URL:
  `lane` (`executable` default, `timer`, `suspended`, `deadletter`, `history`), `older`
  (created more than N minutes ago), `engine` (one engine id), `dueWithin` (due within N
  minutes), `definition` (a process definition id), `exception` (`true`: only jobs with an
  exception), `element` (a BPMN element id, exact) and `sort` (`created:asc`). Due window,
  definition, exception and element are applied by the engine. An engine that cannot apply one of
  them (Flowable 6.3 has no element filter, the history lane has no element, definition or due
  filter) is named on the page and its jobs are left out (#979). Columns: engine,
  job, instance, definition, element, retries, due, exception (first line), lock owner,
  created. Three views are links: timers due in the next hour, executable older than 15 min,
  dead-letter. The lane chips of the engine health strip open
  `/jobs?engine={engineId}&lane={lane}`. VIEWER floor. Row actions go through the instance action
  door (#922). On the dead-letter lane jobs can be ticked and retried together (RESPONDER, #981):
  one `retry-job` bulk job through `POST /api/bulk` with one item per job id, reason ≥10
  characters, at most 200 jobs, per-job report in the operations drawer (§7). Only ticked jobs in
  the list are sent, and a changed filter clears the ticks. There is no bulk delete.
  The filters of the address can be saved as a named view and published to the team (#982): the
  stores and rules of §8, `page` = `jobs`. This page lists only its own views, and no other page
  lists them; a name is taken per page.
- **Task browser** (`/task-browser`, `GET /api/tasks/browse`) is additive. It filters open tasks
  (definition, assignee, owner, candidate group, unassigned, overdue, created range) and bulk
  reassigns the selection. It does not replace this person search.
  The page's filters and the table sort live in the URL query, so a reload or a pasted link
  shows the same list; a typed filter reaches the request after a 400 ms pause or at once on Enter or the Apply filters button.
  A bulk action holds only tasks that are ticked and in the current list; the task name links to
  the Tasks tab of its process instance. An unassigned row has a *Candidates* button that reads
  and shows the task's candidate users and groups on demand, in the words of the Tasks tab (#992).
  **Scope-filtered reads (R-SAFE-17, issue #747):** under `inspector.security.scope-reads-enforced`
  the browse (and the jobs explorer, `GET /api/jobs`) covers only the engines the caller may read,
  narrowed silently like an implicit all-engines search; a task's identity links on any other
  engine (`/api/tasks/{engineId}/{taskId}/identitylinks`) answer the same 403 as every other
  engine-scoped read, before any engine call. Independent of enforcement (#752), that
  identity-links read needs at least VIEWER on the engine (the instance identity-links rule): a
  signed-in user with no role there gets the same 403 with enforcement off too. The fan-out reads
  (catalog definitions, deployments, engine list/system, jobs explorer, person task search, task
  browse, instance search, triage dashboard/trends/leak views) need at least VIEWER on some engine,
  enforcement on or off (#758): a user with no role anywhere gets `403 no-engine-role`; a VIEWER on
  one engine still reads the whole fleet with enforcement off. Off ⇒ every engine, as before. Every controller
  route that returns per-engine data is scoped by method security naming the engine, by the
  read-scope gate, or is a named exception — the route sweep and its guard test
  (`EngineScopedRouteGuardArchTest`) are in ARCHITECTURE §4 (the
  "Per-engine read scope" note).
  The page opens with every filter off (Overdue is opt-in) so it shows tasks when tasks exist;
  an empty result states "No open tasks match the active filters: …" and offers a one-click
  *Clear filters*.

### 4e. Incident ledger — persisted failure-class lifecycle *(v2, R-BAU-10 — ★ SHIPPED, S1–S5 landed 2026-07-19, [INCIDENT-LEDGER.md](INCIDENT-LEDGER.md))*

Stage 0 answers "what is failing NOW"; the ledger answers "what happened, when, and did it
come back". A dedicated route (`/incidents`, VIEWER floor) lists one **incident** per
normalized error signature (the same R-SEM-03 `(algoVersion, sha256)` contract — fleet-wide:
one root cause = one card, per-engine × definition breakdown inside), persisted by the BFF
so history survives DLQ drains:

- **Lifecycle**: `OPEN → RESOLVED → REGRESSED`. Resolve is strictly human (OPERATOR+,
  required reason ≥10 chars + optional ticketId, audited as a config event; optional
  explicit **"also acknowledge"** checkbox invokes the R-BAU-01 ack flow as a second,
  separately-audited action). Reopen is the human undo (reason required). REGRESSED is automatic —
  gated on a **post-resolve zero-state** (at least one sampler cycle must observe the
  class absent/zero after resolve, so retry-lag can never instantly regress a fresh
  resolve) plus a configurable minimum count (`inspector.incidents.regression-min-count`).
  "Quiet" (no sighting inside `inspector.incidents.quiet-window`, default 24h) is derived
  at render, never stored.
- **Episodes**: each open→resolve cycle is a persisted episode (started/ended/by/reason/
  ticket/peak) — per-episode time-to-resolution is readable off the detail view, the
  post-incident-review substrate.
- **Episode action attribution** *(v2, #358 item 2)*: each episode on the detail view
  additionally carries `actionsDuringEpisode {count, byVerb, byOutcome, truncated}` — a
  read-only, audit-side aggregate of corrective actions attributed to that episode's
  `[startedAt, endedAt-or-now]` window, closing the "per-class intervention outcomes are
  underivable from any read API" gap (audit rows carry no signature; `payload` stays null
  over REST, R-AUD-03). Zero payload de-minimization, zero new engine calls, zero changes to
  any corrective-action rail — an over-inclusive, aggregate-only tally (no engine/instance
  id, actor, or reason), never an exact per-instance join. Fail-closed under R-SAFE-17: the
  block is OMITTED entirely, never narrowed, whenever the incident's own scope projection is
  partial (mirrors this same section's `relatedBulkJobs` issue #329 narrowing, on the same
  endpoint). **Rendered** (#662) on each episode row as one line — count (`≥` when
  truncated), kinds and outcomes, largest first, e.g. "6 actions during this episode:
  retry-job ×6 · ok 6" — with the over-inclusion caveat inline and an "open in Ops log" link
  to `/audit?since=<startedAt>&until=<endedAt>&engineId=<engine>` — `until` only for a
  closed episode, `engineId` only when the class sits on exactly one engine (the log filters
  on one engine). The Ops log seeds its Since / Until / Engine filters from those params, and
  `GET /api/audit` (+ `/export`) bounds `until` inside the query, never after the capped page.
- **Timeline**: a per-incident occurrence time-series (total / dead-letter / retrying per
  sampler bucket) powers the detail view's arrival-rate timeline (detail-only — list cards
  carry no series, deliberately avoiding a per-card N+1); truncated samples
  carry the R-SEM-12 lower-bound marking end-to-end (a truncated point renders as a floor,
  never a dip). 400-day drop-partition retention; incident + episode rows persist.
- **Ingestion**: piggybacks the R-BAU-08 sampler cycle's existing aggregation — **zero
  additional engine calls**; down engines leave honest gaps (never fabricated zeros); a
  normalizer bump orphans old-generation incidents into a collapsed "archived generations"
  section (needs-re-binding doctrine, like acks).
- **Actions in context**: "Retry all in this incident" is the EXISTING error-class bulk
  door (§7 v1.x #1, RESPONDER, full bulk rails) invoked with the incident's signature;
  recent error-class bulk jobs for the signature render read-only on the detail. The
  ledger itself never mutates engine state.
- **Self-heal statistics** *(v2, research track R2 — backend ★ SHIPPED #351, frontend ★ SHIPPED
  #352, [RETRYING-RISK-LANE.md](RETRYING-RISK-LANE.md))*: each list item and the detail carry an
  optional `selfHeal` block — the per-class self-heal rate (Wilson-bounded), time-to-self-heal
  p50/p90, and sample size, derived from the ledger's own occurrence + audit history (zero new
  engine calls). `INSUFFICIENT_HISTORY` (below the 10-unconfounded-completed-spell floor) is
  the expected, common-for-a-long-time state, not an edge case — the pilot's own measured
  baseline has zero unconfounded completed spells today. A spell is never judged from data the
  BFF could not observe: any spell whose shape (or whose outcome look-ahead) includes a sample
  taken while a registry engine was unreachable is excluded, as is one already in progress when
  the window opened — an engine outage forges a "retries finished, nothing dead-lettered" edge,
  and recording that as self-healing would be fabricated evidence (#302). Informational only (hard rail): never
  gates, reorders, or auto-triggers any corrective action. The UI renders ONLY the server-served
  displayed `lane` (`SelfHealBadge`, exact §4.1 copy, no client-side smoothing/recomputation) on
  the Incident Ledger card and detail (`incidents/SelfHealBadge.tsx`); the Incident Ledger's
  still-open sections (REGRESSED/OPEN/QUIET) additionally sort risk-ranked
  `SELF_HEAL_UNLIKELY → MIXED → INSUFFICIENT_HISTORY → LIKELY`, ties by live total
  (`incidents/selfHeal.ts#compareSelfHealRisk`) — ordering only, nothing is ever hidden. As
  actually built, `selfHeal` is attached only to `IncidentSummary` (not Stage 0's own recomputed
  `ErrorGroup` triage cards), so the risk-ranked view lives on the Incident Ledger, the closest
  surface the shipped DTO drives. `SELF_HEAL_LIKELY`/`SELF_HEAL_MIXED` are not reachable
  end-to-end on this deployment (the transiently-failing harness seed that would exercise them
  is a deferred #351 follow-up) — covered by component tests over synthetic props instead.
  **Reconciled with attention ordering (#354, ALARM-COST-MODEL.md §3.1/§11):** `IncidentSummary`
  also carries the optional #353 `attention` score, and that score already folds in this SAME
  self-heal signal (§11's `lane → p_heal` band map) — sorting by `compareSelfHealRisk` on top of
  an attention-ordered list would double-count self-heal and silently override the server's
  order. `incidents/attention.ts#incidentOrderComparator` (used by `sections.ts#bucketIncidents`
  in place of a bare `compareSelfHealRisk`) ranks by the server `attention` score — mirroring
  the backend's own `score DESC → total DESC → signatureHash ASC` tie-break — when EVERY row in
  the list carries one, and falls back to EXACTLY the `compareSelfHealRisk` ordering above
  otherwise (the shipped, flag-off, expected-today case, unchanged from #352). **The choice is
  made ONCE per list, never per pair** (post-ship correction, ALARM-COST-MODEL.md §13 F1): as
  first shipped it was a per-pair rule — the attention path only when BOTH sides carried the
  block — which is non-transitive, admits a strict cycle, and, because V8 never throws on a
  broken comparator, sorted the REGRESSED/OPEN/QUIET sections into silent garbage whenever a
  mixed array arrived (one class whose scoring threw, or a model-cache TTL expiring mid-page, is
  enough). A mixed list now degrades WHOLESALE to the well-tested self-heal ordering. The
  Incident Ledger card and detail also render the shared `AttentionBadge` off
  `incident.attention` alongside the self-heal badge, and the detail sparkline marks BOTH
  occurrence honesty flags — `truncated` (a floor) and `cycleComplete = false` (blind: an engine
  was unreachable, so the dip is an outage, not a drain) — with distinct shapes and their own
  legend lines. A THIRD occurrence field, `fleet` (V22/#372), records the pass's observation
  SCOPE rather than its quality — which enabled engines it fanned out over — because a registry
  disable/enable moves a multi-engine class's LEVEL with both quality flags perfectly clean. It
  ships on the wire for measurement and honesty; rendering era boundaries on the sparkline is a
  deliberate non-goal of that slice.
- **Non-goals v1** (recorded with the panel review): assignee/severity fields, auto-resolve
  policies, external alerting/deploy correlation, reporting dashboards/CSV export.

### Definitions and deployments (#483)

`/definitions` is the cross-engine catalog: one row per engine and key (latest version),
name, running count (count-only, ≥ when a leg is capped or failed), suspended state, and a
20-second cache. Failed and Oldest failure come from the Stage-0 dead-letter scan
(`definitionFailures`, a lower bound when the scan is capped); the default sort is failed
first, and the Failed cell links to the filtered search. Filters and sort live in the URL
(#910, #912, #913). A row opens `/definitions/{engineId}/{definitionId}` (the open tab is
`?tab=`, #911) — read-only diagram and BPMN
XML, start and instance event subscriptions, the four job lanes filtered by definition
(lower bound when a lane fails), and a version selector. Compare renders an element diff
on bpmn-js (added `+`, changed `~`, removed listed); no difference is said in words, with what
was and was not compared (#996). It is a BFF structural diff, not an
engine migration check. `/deployments` lists deployments: the name filter and the sort
(`?name=…&sort=name:asc`) live in the URL, typing is sent 400 ms after the last key or at
once on Enter, and every column sorts in the browser; an ADMIN deletes one through the
tier-3 verb (cascade off unless set, live-instance count re-checked at execute, typed
deployment id on prod). Case definitions on a 6.8+ engine appear in the catalog; their
diagram and BPMN job lanes say so instead of pretending to be process definitions.
`/cases` ("Cases" in the navigation, #905) is the CMMN entry point: the latest case
definitions from the same catalog, on the engines with the `scopeType` capability, each with
links to the definition and to its versions; an engine without CMMN is named, and with no
such engine the page says so and asks for nothing. The running count of a definition opens
`/cases/instances`, the list of the cases it counts (#991); one known case opens through the ID box.
`/cases/instances` (`GET /api/cases`, VIEWER, read scope respected) lists case instances across
engines, newest start first, 20 per page with "Load more cases": id (opens the case page), business
key, state, start, definition, engine, and the end time of ended cases. The filters live in the URL:
`state` (`running` default, `ended`), `engine`, `key` (case definition key, all versions),
`definition` (one version, what the running count sets; "Show all versions" drops it),
`businessKey` and `sort`; both keys match exactly, because Flowable 6.8 has no "contains" there. An
engine without CMMN, one that was not read (with its error) and one that did not apply a filter are
named and their cases left out, never counted as empty. An empty list says which filters and which
engines it stands for.
Uploading a deployment stays out (§11, decision #505).

**Definition heat (#784 API, #785 Heat tab).** `GET
/api/definitions/{engineId}/{definitionId}/heat?n=&refresh=` answers the `DefinitionHeat` of
[DEFINITION-HEATMAP.md](DEFINITION-HEATMAP.md) §6 for ONE BPMN definition version: per node
executions, distinct instances, hit %, `armedNotTaken`, avg/p50/p95/max, share and tier; the
outcome funnel; `coverage` (`FULL`, `NO_FLOW_HISTORY`, `NO_ACTIVITY_HISTORY`, `NO_HISTORY`, read
from the data, never from engine config); `structure` (`RESOLVED`/`UNAVAILABLE`, whether the
version's BPMN resolved armed event-gateway branches); and the honesty fields. It is always a
SAMPLE: the newest `n` finished instances (default 200, clamped to `[1, 1000]`,
`inspector.heat.*`), `finishedTotal` the "of M" from the same bounded query, and an instance
whose activity rows do not fit one page, whose read fails, or that has no row while others do
is dropped and counted (`droppedInstances`, `dropReasons`, `partial`). VIEWER on that engine,
read scope respected; no variable value in the response. Cached 10 minutes per (engine,
definition, N) with `asOf` and `cached`; `refresh=true` re-gathers at most once per 60 s per
definition version, whatever `n`; a refused refresh answers as a plain read (the cached value,
or a gather when that `n` is not cached) with `refreshThrottledUntil` (the instant the next
refresh is allowed; null otherwise). Every per-instance read failed, or the engine did
not answer → 503 (`heat-unavailable` / `engine-unavailable`), never an empty map; unknown
definition → 404 `definition-not-found`; a CMMN case definition → 400 `heat-bpmn-only`.

## 5. Corrective actions — the verb catalog

Every verb states what is preserved. Guard tiers per §6. All calls in
[ARCHITECTURE.md §4](ARCHITECTURE.md); Flowable mappings in the `flowable-rest` skill,
operator-facing engine-call parity in the generated **REST Parity Appendix** (R-L3-02 —
built from the same code as the path whitelist, CI-failing on drift; the UI offers both
"show BFF cURL" and **"copy as engine cURL"** with a `$ENGINE_CRED` placeholder). The
**"Show as cURL"** affordance (v1.x #6) is **server-computed** — the BFF renders the exact
command it will dispatch to its OWN whitelisted verb endpoint with a placeholder credential
(never a live token or an engine path), and the UI shows it verbatim (never re-assembled
client-side, mirroring the search cURL invariant). Present on every tier-1+ action modal
**and every tier-0 inline retry flow** (BPMN dead-letter retry, CMMN case retry — issue
#103 closed the modal-only gap); the "copy as engine cURL" / REST Parity Appendix variant
remains v2.

### 5.0 Language safety & reversibility (R-SAFE-02/03/04)
- Every verb renders a **plain-language secondary label**, spec'd here, not improvised:
  Retry job — *"run the failed step again"* · Retry now — *"run it right now and watch the
  result"* · Trigger timer — *"stop waiting, continue immediately"* · Unstick — *"deliver
  the message/signal this step is waiting for"* · Suspend/activate — *"pause / resume this
  case"* · Edit variable — *"change a data value on this case"* · Complete task — *"finish
  this task on the user's behalf"* · Rerun from activity — *"go back and redo from a chosen
  step"* · Change state — *"move the case to a different step (cancels where it is now)"* ·
  Restart — *"start a fresh copy of this case"* · Suspend definition — *"stop this process
  type for everyone"* · Terminate — *"kill this case permanently"* · Delete dead-letter job
  — *"discard the failed step (the case can never continue past it on its own)"* · Migrate
  — *"move this case to a newer process version"*. Engine terms carry glossary tooltips (§0).
- Every verb carries a **reversibility badge** in menus and confirms: `REVERSIBLE`
  (compensating verb named — suspend↔activate) / `RECOVERABLE` (no undo, rescue path named —
  deadletter-delete → change-state) / `IRREVERSIBLE` (terminate, trigger-timer, retry of a
  non-idempotent job). Retry verbs carry the honesty note: *"the queue move is reversible;
  the side effects of the executed job are not."* For modal-less tier-0 verbs the badge is
  visible ON the button (suspend/activate wear `REVERSIBLE` next to the label — a hover
  title is not a badge), and the §6 outcome line repeats it with the compensating verb
  named: *"Instance 12345 suspended — reversible; Activate resumes it."* An outcome line
  states only deltas the call itself guarantees — it never asserts a job-lane move
  (suspend touches executable jobs only; a dead-letter job stays dead-lettered and its
  Retry stays available).
- **Tier-0 friction floor on prod** for verbs that fire irreversible external side effects
  (trigger-timer, retry-now): a two-step inline button confirm (click → "Fire timer for job
  8123?" → click) — sub-second, no modal. Queue-state-only verbs stay single-click.

| Verb | Semantics (UI copy states this) | Tier |
|---|---|---|
| **Retry job** | Dead-letter job moves back to the executable queue; history & variables kept; engine-default retries restored | 0 |
| **Retry now (diagnostic)** | Executes the job synchronously; success or the live exception shown immediately (hard timeout; long jobs blocked) | 0 |
| **Trigger timer now** | Timer fires immediately, takes its normal path | 0 |
| **Unstick event wait** | Deliver message / signal / trigger to a waiting execution (event subscriptions made visible first) | 1 |
| **Suspend / activate instance** | Execution pauses/resumes; executable jobs move to/from the suspended lane — a dead-letter job is unaffected (stays dead-lettered, Retry available) | 0 |
| **Edit variable** | Via the §4a editor: form-first typed widgets, leaf-level json edits, opt-in source mode; old→new path-diff verification; compare-and-set; scope-aware (process vs execution) | 1 |
| **Complete task with data** | Task closes with overridden output; warning: a skipped/forced task never writes its own outputs — edit them here (via the shared §4a change-set editor) | 1 |
| **Reassign task / return to team** *(v1.x #6, landed)* | Reassign to a specific user, or clear the assignee (return-to-team) so the task falls back to its candidate groups; **ACTIVE tasks only** (a completed task can no longer be reassigned); task state otherwise untouched. Bulk reassign/return uses the same verbs (cap 200, reason ≥ 10, per-item audit) | 1 |
| **Claim / unclaim** | Claim sets the assignee (`POST` action `claim`). An empty assignee unclaims. IDM user check only when the engine bundles IDM | 1 |
| **Delegate / resolve** | Delegate hands the task to another user (`delegationState=pending`). Resolve returns it. Resolve refuses a task that is not delegated | 1 |
| **Update task** | `PUT` the named fields (name, description, owner, due date, priority, category). The audit row and the toast record old → new. A null field is left alone | 1 |
| **Identity link add / remove** | Candidate (or assignee/owner) user or group on the task. IDM existence check on add only when IDM is probed present; a missing IDM route is not "user missing". The engine body is `{user\|group, type}` on 6.3.1, 6.8 and 7.1 (`userId`/`groupId` is a 400). The task verbs on this page are pinned on real 6.8 and 7.1 by `TaskAdminVerbsIT` (#763) | 1 |
| **Delete task** | `DELETE` the open task, including a standalone task with no process instance. ADMIN, typed task id on prod | 3 |
| **Rerun from activity (with overrides)** | Guided composite: variable edits first (§4a change-set), then change-state; token re-enters the chosen activity; history append-only | 2 |
| **Change state / move token** | Cancels ALL executions at the source activity, starts at target. The Executions tab shows each token; selecting one pre-fills that activity, and the move still cancels every token sitting on it. Guardrails: blocked on multi-instance bodies, parallel-join warning, suspended-check (offer activate-first), preview labeled *BFF simulation* (engine has no dry-run) + exact REST body shown | 2 |
| **Restart as new instance** | Completed/terminated instance re-launched with copied historic variables; **explicit fork: pin original definition version vs latest**; new instance ID | 2 |
| **Suspend / activate process definition** | One call stops or resumes new instances of a definition, and optionally running ones. An ISO-8601 `effectiveAt` schedules it; omitted means now. The "bad deploy" brake | 3 |
| **Delete deployment** | Deletes one deployment. Cascade defaults off and is refused while running instances exist or the live count cannot be proved. Typed deployment id on prod. Irreversible. No upload (#505) | 3 |
| **Add / remove participant** | User identity link on a running process or case (`participant` by default). The starter link is shown and cannot be removed. IDM check on add only when IDM is probed present | 1 |
| **Terminate / delete instance** | Irreversible; runtime state destroyed; **cascade to call-activity children enumerated in the confirm**. The operator reason is sent to the engine as `deleteReason`, prefixed `inspector:<actor>[:ticket]:reason` and capped at 4000 characters. The engine still records the service account as the actor; the Inspector audit log is who asked | 3 |
| **Delete dead-letter job** | ⚠ Orphans the execution permanently (only rescue afterwards: change-state). ADMIN-only, explicit warning | 3 |
| **Delete job** (executable or suspended lane) | Discards one job; the execution may be orphaned. ADMIN, typed job id on prod. When the job row reports an executor lock (`lockOwner`; Flowable 7.x reports it, 6.8 does not), the confirm names the owner and the lock expiry and says that the other jobs of the instance wait until then: the delete does not release the lock ([flowable-engine #4364](https://github.com/flowable/flowable-engine/issues/4364)). Remove the warning when #4364 is fixed upstream | 3 |
| **Migrate a cohort** *(#482, #496)* | The bulk verb `migrate-instance` (§7) over one or more completed cohort analyses, on any engines: the same per-instance migrate for each instance of the analysis's executable set. Blocker-carrying instances are never sent; each item asserts the digest its analysis recorded. By-definition `/migrate` and `/batch-migrate` are not used — they ignore an instance list (measured 2026-10-22). Prod types the **count**. | 3 |
| **Analyze a cohort** *(#495)* | Read-only estimate over a filter (business key, start range, or one variable equals): one existing preview per instance, aggregated by activity id × finding code. Blockers (`BLOCKER_ADVICE`) are listed with their reason and excluded from the executable id set; each instance's `activityStateDigest` is stored for the migrate job. Stored in `migration_analysis`; a re-GET is the stored row, readable by an ADMIN only (#773): a non-admin gets the same 403 for a stored and an unknown id, and an ADMIN of another engine than the row's gets the unknown-id 404 — the same holds for the case-analysis and hierarchy-plan reads. Banner: "Inspector estimate — the engine is the only ground truth at execute". On Flowable 8.0+ each preview also carries the engine validator's answer, so the analysis stores `engineValidatedCount` (of the analyzed instances) and `engineMessages` (identical sentences grouped with an instance count, the instance id masked), shown in the cohort modal as advice; they change neither the executable set nor any rail. Below 8.0 the modal says engine validation is not available, never "no messages". Wider than 500 is a labelled lower bound, which the migrate job refuses. Does not migrate. | 3 |
| **Migrate a hierarchy** *(#497)* | A parent and its running call-activity descendants in one plan, **children first, then parent** — the bulk verb `migrate-instance` (§7) with an order. The plan is the running tree under one instance or a cohort, read under the Hierarchy caps (depth 10, 50 children per node, 500 nodes) and stored; a tree wider or deeper than the caps is reported with exact totals and refused, not partly migrated. Per source definition the operator configures a target and mapping (one cohort analysis over that definition's instances) or skips it. A child that failed, is unknown, was not run, is protected or was blocked by the analysis leaves its parent `not_run` with the named cause — unless a read shows that a not-run or skipped child is no longer running or already on its target (nothing is left to migrate, whether that happened before or after its analysis); never the reverse; siblings continue. Right before a parent is sent its running children are read again: one that is not in the plan (started after the plan was stored) leaves the parent `not_run` naming it, until a new plan holds it. A stored plan older than `inspector.hierarchy-plan-max-age` (default 24 h) is refused at submit and purged by the retention job. A definition that is also its own ancestor is reported. Prod types the **executable count**. One audit correlation id for the plan. The plan builder opens from the Hierarchy tab of the parent (**Migrate this hierarchy…**, ADMIN): the tree, and per definition its status (Pending · Analyzing… · Configured · Analysis failed · Skipped), a target version, an optional mapping, Configure or Skip; submit sends the stored plan id. | 3 |
| **Migrate instance** *(v2)* | Move instance to another deployed version of the same key. **Inspector static pre-check (NOT an engine validation** — up to Flowable 7.2 the REST API exposes no migration validator, P0 spike 2026-07-09): a BFF model diff flags activities that can't auto-map; the engine is the ground truth only at apply. **On Flowable 8.0+** (capability `migrationValidation`) the pre-check also sends the same document to the engine's `validate-migration` (a side-effect-free read: not audited, never retried) and lists the engine's messages next to the static findings (`engineValidated:true`, `engineMessages`); they are advisory like the findings, a failed validator call leaves the estimate standing with a note, and execute is unchanged. The pre-check emits **typed findings** (INSTANCE-MIGRATION.md §14 — a CLOSED 9-code vocabulary with `taxonomyVersion` (the ninth, `MULTI_INSTANCE_CHANGED`, warns when a mapped activity's multi-instance setup differs between the versions), severities `BLOCKER_ADVICE`/`WARNING`/`INFO`), rendered by severity and labelled "BFF estimate — the engine is the only ground truth at execute". Exactly **two** refusals, both 422: document-construction impossibility (a token with no target id and no operator mapping), and **`scope-collapse-token-loss`** — a dissolving subprocess scope holding **two or more live tokens**, where live calibration on 6.8/7.1 measured the engine returning **200 while silently destroying all but one token** (no error, no delete reason, no job), which can park the instance forever at a join whose sibling branch is gone; no mapping can fix it, so the estimate is the only place it can be caught (§14.11). A **single-token** removed scope and a removed **boundary subscription** are WARNINGS, not blockers — the engine accepts both, so blocking them made a legitimate recovery impossible through the BFF. **Findings are advisory-only: green or red, no rail moves.** Honest banner ("this is not a Flowable validation … the engine's own check runs only when you execute"); ADMIN unconditional + typed **business-key** confirm on prod; IRREVERSIBLE, never auto-retried (post-dispatch timeout ⇒ UNKNOWN + verify-now); single first, batch later. Mapping editor: table, side-by-side **Diagrams** click-to-map (fan-out/fan-in, many-to-many refused with the reason, findings overlaid on the source canvas — §4a), expert JSON; the BFF recomputes the wire document from the proposed mapping. See `docs/INSTANCE-MIGRATION.md` | 3 |
| **Migrate a case cohort** *(#500)* | The bulk verb `migrate-case` (§7) over completed case analyses: one single-case migrate per clean case of the analysis. The analysis is the single-case pre-check per case — a case with a live plan item whose definition the target model lacks is a blocker, listed with its reason and never sent. Each item asserts the source definition and live plan-item set its analysis recorded. Flowable 6.8+. Prod types the **count**. | 3 |
| **Batch-migrate cases by definition** *(#500, Flowable 7.x)* | Every running case of one case-definition version, as one engine batch. No filter and no per-case check, so it is sent only when the target model keeps every plan-item definition of the source; otherwise, or when no plan-item definition can be read from the source model, it is refused and the cohort is the way. The engine answers before any case has moved; the batch list shows the per-case result. Greyed with the reason on 6.x and refused by the BFF with `version-gate` before any engine call. Prod types the **running count**. | 3 |
| **Migrate ended cases' history** *(#500, Flowable 7.x)* | Re-points the history of the ended cases of one version, or of one ended case, to another version of the same case key. Running cases are not touched. Same version gate. Prod types the **ended count** (one case: its id). | 3 |
| **Migrate instance** *(v2)* | Move instance to another deployed version of the same key. **Inspector static pre-check (NOT an engine validation** — up to Flowable 7.2 the REST API exposes no migration validator, P0 spike 2026-07-09): a BFF model diff flags activities that can't auto-map; the engine is the ground truth only at apply. **On Flowable 8.0+** (capability `migrationValidation`) the pre-check also sends the same document to the engine's `validate-migration` (a side-effect-free read: not audited, never retried) and lists the engine's messages next to the static findings (`engineValidated:true`, `engineMessages`); they are advisory like the findings, a failed validator call leaves the estimate standing with a note, and execute is unchanged. The pre-check emits **typed findings** (INSTANCE-MIGRATION.md §14 — a CLOSED 9-code vocabulary with `taxonomyVersion` (the ninth, `MULTI_INSTANCE_CHANGED`, warns when a mapped activity's multi-instance setup differs between the versions), severities `BLOCKER_ADVICE`/`WARNING`/`INFO`), rendered by severity and labelled "BFF estimate — the engine is the only ground truth at execute". Exactly **two** refusals, both 422: document-construction impossibility (a token with no target id and no operator mapping), and **`scope-collapse-token-loss`** — a dissolving subprocess scope holding **two or more live tokens**, where live calibration on 6.8/7.1 measured the engine returning **200 while silently destroying all but one token** (no error, no delete reason, no job), which can park the instance forever at a join whose sibling branch is gone; no mapping can fix it, so the estimate is the only place it can be caught (§14.11). A **single-token** removed scope and a removed **boundary subscription** are WARNINGS, not blockers — the engine accepts both, so blocking them made a legitimate recovery impossible through the BFF. **Findings are advisory-only: green or red, no rail moves.** Honest banner ("this is not a Flowable validation … the engine's own check runs only when you execute"); ADMIN unconditional + typed **business-key** confirm on prod; IRREVERSIBLE, never auto-retried (post-dispatch timeout ⇒ UNKNOWN + verify-now); single first, batch later. See `docs/INSTANCE-MIGRATION.md` | 3 |

Explicitly **not offered** (API honesty, §11): Temporal-style
reset-to-history-point (impossible on an append-only history), engine-verified change-state
preview (no dry-run exists). Timer *reschedule* is offered on Flowable 7.x only and refused on 6.x
with `timer-reschedule-unsupported` (pinned by `TimerReschedule7IT`).

### 5.1 Remediation playbooks — fix once, apply to the class *(v2 headline)*

Real incident fixes are rarely one verb; they are a sequence (edit the poisoned variable,
*then* retry the dead-letter job). The playbook feature turns the audit log from
retrospective compliance into forward-acting automation:

1. The operator repairs **one exemplar instance** interactively; every step is already
   audited with full payloads and old→new values.
2. Once the exemplar reaches a healthy state, the tool offers: *"Replay this N-step fix on
   the other members of this error group?"* — the recorded verb sequence becomes a
   **playbook** bound to the error-class signature.
3. Replay runs through the standard bulk-job machinery (§7): per-item **precondition
   recheck before each step** (is the variable still the bad value? is the job still
   dead-lettered?), `ok/failed/skipped/unknown` per item **per step**, stop-on-first-failure
   per item, cancel, stagger.

**v1 discipline (where the design leadership lives):** replay supports **literal values and
verb sequences only** — the dominant incident shape is one bad config/reference value
poisoning N instances identically. Per-item expressions/parameterization are a later
extension, never a silent default. A playbook is only offered when the exemplar
demonstrably transitioned FAILED → healthy after the recorded sequence (the evidence is
shown in the replay wizard). Guard tier 4 applies (scope enumeration, reason, type the
count); playbooks are stored, named, and re-runnable against future occurrences of the same
error class — reviewable like the audit rows they came from.

No competitor ships this: Camunda bulk-retries an incident group, Conductor reruns with
overrides, Step Functions redrives — all single-verb. Recorded multi-step remediation
applied to an error class is the differentiator.

### 5.2 Sibling diff — "why did this one fail when 9,999 succeeded?" *(v1.x)*

From a failed instance's detail page: **Compare with a sibling** — a completed instance of
the same definition version (auto-suggested: the most recent successful sibling — same
`processDefinitionId`, `finished` in the Flowable sense of reaching an end event rather than
dead-lettering). The picker lists the recent completed siblings from the same scan (endTime
desc, capped at the scan size) to choose from without pasting anything; the manual id input
remains the escape hatch for anything outside that list — an older run, a cross-definition
compare, or when the sibling query itself failed. A brand-new definition version with no
completed run yet lists nothing and drops straight to the manual input. When the lookup answers
an explicit `found=false`, the banner's compare button is disabled with the reason and offers two
searches (completed runs of any version, active runs of the definition); a pending or failed
lookup leaves it enabled (#936). Rendered as three synchronized diffs, **all from historic queries** (read-only,
cheap — the successful siblings are gone from runtime, so runtime tables are never touched):
- **Variables** — key-by-key value differences on the **256 KiB capped projection** (the same
  truncated projection the ledger renders); a value over the cap is never fetched in full just
  to compare — the pair is flagged *values differ beyond preview*. Additions, removals and
  changes carry +/−/± glyphs (never colour alone). A secret-named pair (R-AUD-11) is
  *hidden — secret-named* (`MASKED`) instead of same/changed — the comparison would be a 1-bit
  oracle on the hidden value; presence on one side only is still reported.
- **Path** — the activity sequence each instance took; the diverging activity-id sets drive the
  shared diagram, differentiated by **stroke style + endpoint glyphs, not red/green hue**
  (SPEC §10a): the failed run's unique path solid/heavy, the sibling's dashed.
- **Timing** — per-activity duration bars side by side (loops sum across occurrences); the
  stalled step carries no subject duration and is flagged so "where it stalled" reads at a
  glance.

A cross-definition sibling (manually picked) still diffs, flagged as a definition mismatch so
the comparison is never silently misleading. The second-most-asked 3am question after "why is
it stuck" gets a one-click answer.

Honesty on failure (R-SEM-12): the empty "no comparable sibling exists" state is shown **only**
when the auto-suggest query succeeds and the backend explicitly answers *found = false*. A
failed auto-suggest query — a network reject, a downed proxy, a 5xx, or a missing route — is
never allowed to masquerade as that empty state; it surfaces an explicit fetch-error banner
that says so, so an operator never mistakes an unreachable engine for "this failure had no
known-good precedent". A manual sibling id that the engine has no record of (400/404) is
distinguished in turn from an infra failure: the operator is told the id was not found on this
engine (a fixable input), not that the diff itself broke.

### 5.3 CMMN case scope — dead-letter retry & delete (Case Inspector Phase 3)
The verb catalog is BPMN-shaped (targets a process instance), but the rails are scope-neutral:
audit (keyed on a generic instance id), RBAC tier, reason discipline, the protected-instance
guard, fail-closed audit, no-auto-retry, and the server-computed cURL all apply unchanged to a
CMMN case. Phase 3 turns the read-only case detail (§4 Stage 2) into an actionable one for the
two dead-letter verbs a co-deployed CMMN case needs — **Retry job** (tier 0 / RESPONDER) and
**Delete dead-letter job** (tier 3 / ADMIN) — the same verbs as BPMN. Both are offered per
dead-letter job in the case's "why-stuck" panel, capability-gated on `scopeType` (Flowable ≥ 6.8 —
older engines are dead-letter-blind on the cmmn context, greyed never hidden). Retry is a tier-0
inline confirm; delete is a tier-3 typed-confirm modal (required reason ≥ 10 chars; on prod, the
typed token = the job id) whose blast-radius copy is scope-honest — deleting a dead-letter job orphans its plan item; the rescue is `change-plan-item`. Also on the case route: `plan-item-action` (trigger/enable/disable), `change-plan-item` (activate/available/terminate, ADMIN on prod), `terminate-case` and `delete-case` (tier 3, no engine delete reason), and `edit-case-variable` (compare-and-set; a null-valued case variable, which 6.8/7.1 list but 404 on the single read, is read from the list for the compare, #718). See `docs/CMMN-CASE-DETAIL-PHASE-2.md`.
**Case migration** (tier 3 / ADMIN): `migrate-case` moves one running case to another version of
its case definition (6.8+; typed case id on prod). At scale: a filtered case cohort through the
bulk machinery (6.8+), and — on Flowable **7.x only** — a batch over every running case of a
version and migration of ended cases' history (by version, or one case). On an older engine the
7.x controls are greyed with the reason and the BFF refuses with `version-gate` before any engine
call. The on-ramp is the case-versions page (running and ended counts per version), reached from
the definitions catalog. See INSTANCE-MIGRATION.md §7.3.
Only the two scope seams differ from BPMN: the server-fresh restatement reads the job by-id from
the `/cmmn-management` DLQ (cap-free) and keys ownership on `caseInstanceId`, and the one engine
call is the `/cmmn-management/deadletter-jobs/{id}` sibling — `POST … {"action":"move"}` for retry,
`DELETE …` for delete — byte-identical to the process-api shapes (both live-proven 6.8, HTTP 204,
2026-07-08). All other single-target verbs (suspend/activate — cases can't suspend anyway;
terminate; edit-variable) are out of scope and refused for a CMMN case. Route:
`POST /api/cases/{engineId}/{caseInstanceId}/actions/{verb}`.

## 6. The guard ladder

| Tier | Guard |
|---|---|
| **0** — reversible-ish, single target | No modal. In-flight row state → **outcome with an explicit delta statement** ("Job 8123 moved to executable queue; retries reset to 3") + audit link. Never a bare "success". On the instance page the outcome is a **persistent line** (`role=status`; under the header verbs for suspend/activate, above the job lanes for job verbs) that stays until the next action — not a toast, because a retried job leaves its lane before the request settles and an 8 s toast is easy to miss. A failure uses the same line as `role=alert`; a request that got **no response** reads "outcome unknown — it MAY have executed", never "not sent". After a successful **Retry job** the line adds what happened next: "Retry sent <time> — job failed again <time>" or "— step completed". That is decided from a later re-read of the job lanes and vitals (every 5 s, at most 2 minutes, only while Errors & Jobs is open), never from the retry call itself; nothing of it is written to the audit row and it is lost on reload. Other surfaces (case page) keep the toast. A `REVERSIBLE` verb's outcome also names the compensating verb ("— reversible; Activate resumes it", §5.0) and claims only deltas the call guarantees (§5.0 — no job-lane claims). |
| **1** — data mutation, single target | Diff confirm (old → new, name, scope). Reason optional on dev/test, **required on prod**. |
| **2** — flow surgery, single target | Confirm + **required reason** + plan-as-a-sentence + raw REST body preview. |
| **3** — destructive, single target | Modal restates the target **server-fresh** (warns if state changed since the grid snapshot), enumerates cascade victims, environment color band. Required reason. On prod: **typed token = the business key** (target-specific — never a generic "yes"/"DELETE"). Cancel-focused; Enter never submits. |
| **4** — destructive, bulk | Wizard: scope enumeration (count, per-engine split, expandable list; filter-based selections re-resolved at submit with drift shown) → required reason → prod: **type the count** → async tracked job. **Refuse-unscoped**: no destructive bulk without at least one narrowing filter. **Landed (#100) — `terminate-delete` only**: `POST /api/bulk/destructive/preview` (read-only scope enumeration) + `POST /api/bulk/destructive` (re-resolves and re-validates everything server-fresh, never trusting the preview). ADMIN-hard-gated at the door (fail-fast, before any resolution work) on every target engine. `delete-deadletter`-at-scale needs a job-level, not instance-level, scope resolver — a documented fast-follow (IMPLEMENTATION-PLAN.md), not silently dropped. |

**Synchronous mutations inherit the §7 UNKNOWN discipline — the dual-write rule
(R-SEM-18).** Fail-closed (§9) covers pre-flight; the post-flight leg has its own failure
mode: audit row written `PENDING` → engine call succeeds → the outcome UPDATE to Postgres
fails. The token *did* move. The UI must therefore never render a generic 500 for a
dispatched mutation: it renders **"Action dispatched — outcome verification failed"**, the
audit row stays in outcome `unknown`, and the standard **Verify now** affordance (R-SAFE-09)
applies to single-target actions exactly as to bulk items. Audit row lifecycle is normative:
`PENDING → ok | failed | unknown`; a PENDING row older than `write-ms` + grace is swept to
`unknown` by the startup/periodic reconciler (same sweep as bulk INTERRUPTED, §7). The
guard-ladder error copy distinguishes the three cases: refused pre-flight (nothing
happened), engine rejected (nothing happened, engine's words quoted), dispatched-unverified
(assume it happened until verified).

**Break-glass — normative semantics (R-SAFE-11).** The break-glass account (OPERATIONS §7)
exists for one scenario: the IdP is down during a P1. It bypasses **authentication and the
group→scope mapping only** — the session gets ADMIN-global scope, including protected
instances. It does **not** bypass: the guard ladder (typed tokens, server-fresh
restatement), read-only engine mode (an engine-owner contract, not an emergency lever), the
path whitelist, or audit (fail-closed applies). Under break-glass, a **reason ≥10 chars is
mandatory on EVERY verb including tier 0**, and any `require-second-approval` requirement
is waived (the second approver may be locked out too) — waived approvals are flagged on the
audit row. Every break-glass action carries `breakGlass: true`, appears first in the shift
report, banners every page, and fires the alert channel on login.

Cross-cutting: environment (`dev|test|prod`) drives a consistent color band on badges,
headers, and inside every confirm modal (freeform per-engine colors are demoted to a subtle
accent — color encodes environment, not identity). Disabled actions are greyed **never
hidden**, with a tooltip naming the gate — capability ("needs Flowable ≥ 6.4; billing runs
6.3"), role ("requires ADMIN"), state ("no dead-letter jobs"), or **engine policy**
("registered read-only — set by the engine owner; policy, not your role" / registry
lifecycle `disabled|draft|probe_failed`) — four different next moves for the operator.
Engine policy is also visible BEFORE any refusal: a read-only or non-active engine
co-renders a literal second token (READ-ONLY / DISABLED / …) next to its environment badge
wherever actions are offered, the engines list/dashboard renders a non-active engine
greyed-with-reason rather than silently omitting it, and the `engine-read-only` refusal
copy is never identical to an RBAC denial (R-GOV-04, R-SEM-17).

## 7. Bulk operations

- **v1**: grid-selection bulk (intersection of valid actions), cap 200 items, **reason
  mandatory ≥10 chars** (usability fix C-back: unified across every submit door — the
  ticked-selection door used to allow it blank, which the error-class and filter doors
  never did). The numeric caps are **disclosed verbatim in every submit modal's copy**
  (R-NFR-01, usability W2 #5): the 200-cap doors state the cap and name the filter-scope
  bulk (cap 5,000) as the door for larger sets, BEFORE the server's over-cap refusal can
  surprise anyone — executed as a **persisted tracked job from day one** (R-SEM-10; resolves the
  earlier §7↔ARCH §4 ambiguity: one machinery, restart-safe), with per-item result report
  (successful IDs vs id→error table, Conductor `BulkResponse` style) and an **aggregate
  readout** "N of M dispatched · ok/failed/skipped/unknown" (R-SEM-11).
- **Delete completed history** (`delete-history` / `delete-case-history`, ADMIN): finished instances only, an ended-before bound is mandatory, a definition key is mandatory on prod, a run over 5,000 matches is refused, a prod run types the count (the page never fills it in; the delete is offered only for a preview of the filter on screen, and a filter edit discards the preview), and a protected definition key or an `inspector.housekeeping.held-*` hold refuses. Per-id DELETE on the housekeeping lane. Stop leaves the rest `not_run`. The CMMN delete route takes no delete reason. The id-list bulk POST is not the dispatcher (no per-id body). The preview counts the matches per engine with its environment and lists the first 20 with business key, id and engine; the page says PRODUCTION only when a production case matches, while the typed count and the definition key follow the engines in scope (#993). Over the cap the counts per engine are lower bounds ("at least"), and the page says that production can have matches when it is in scope and none was seen. The business key is compared in full or, with the "starts with" choice, by its start; the BFF checks every row itself, because some engines ignore the like filter. After the submit the page keeps a line that follows the job (running, then deleted, skipped, skipped: protected and failed) until it is dismissed (#994). See `docs/reviews/HOUSEKEEPING-WIRE-SHAPE-2026-10-22.md`.
- **Job state machine** (normative): job `PENDING → RUNNING → (COMPLETED | CANCELLED |
  INTERRUPTED)`; item `pending → dispatched → (ok | failed | skipped | skipped (protected) |
  unknown | not_run)`. On BFF startup a reconciliation sweep marks RUNNING → INTERRUPTED;
  the item in flight at crash becomes `unknown` (never re-fired); undispatched become
  `not_run`. No automatic resume, ever: the operations drawer banners INTERRUPTED jobs on
  next login and offers "continue as new job" pre-scoped to `not_run` + `failed`.
  **The job always settles, crash or no crash (#303):** every statement in the dispatch
  loop — not just the per-item engine calls — is guarded, so a store blip at submit,
  dispatch-start, or finish settles the job INTERRUPTED immediately instead of leaving it
  RUNNING until the next restart. A separate periodic sweep (alongside the startup one)
  catches the residual case of a job stuck WITHOUT the BFF process dying — no item-state
  progress for longer than a conservative bound (the largest configured engine write
  budget plus one circuit-pause, times a margin, plus the same grace window the audit
  reconciler uses) — and settles it exactly like a crash-restart job. A healthy job,
  however large or staggered, keeps making steady per-item progress and is never caught by
  this bound; the job's still-open envelope audit row is likewise excluded from the audit
  reconciler's own PENDING sweep for as long as the job itself is genuinely live, so a
  healthy long-running bulk run is never stamped `unknown` mid-flight (previously it was —
  a false NEEDS-VERIFICATION alarm on a job that was simply still running).
- **Scope provenance** (usability fix E1, `V4__bulk_job_scope.sql`): every persisted job
  records which of the three submit doors produced it — `scope_kind ∈ SELECTION |
  ERROR_CLASS | FILTER` — plus a `scope_label` one-liner summarizing what was targeted
  (`"12 ticked instances"` / `"payment v3 · error class"` / a compact criteria restatement —
  statuses + definition key[+version] + engines, ≤120 chars, the same chip notion the
  filter-bulk confirm modal already shows). Surfaced in the operations drawer so a job
  reads "what was targeted" without opening the envelope audit payload.
- **Circuit-open mid-job** (R-SEM-11, issue #101): a fast-fail on an OPEN circuit triggers a
  BOUNDED wait-and-retry for that ONE item (default 20s, polling the breaker rather than
  dispatching a doomed call) — safe because `CallNotPermittedException` guarantees the first
  attempt never actually reached the engine, so the retry can never double-send. If the breaker
  leaves OPEN within the bound, the item retries once and — on success — the rest of that
  engine's items dispatch NORMALLY, never paused; per-item outcomes stay truthful (a recovered
  item's real outcome, never mislabeled by the transient trip). Only when the bound is exceeded
  does dispatch to that engine **pause** — undispatched items stay `pending`, never burned as
  failures; a breaker fast-fail on an already-dispatched item is `failed` (clean rejection);
  `unknown` stays reserved for true ambiguity (timeout per registry `write-ms`). Only the
  tripped engine pauses — other engine groups run on independently throughout, bound or no
  bound. When the job finishes, the held `pending` items settle `not_run` (never attempted) and
  the job is **INTERRUPTED**, not COMPLETED, so the "continue as new job" affordance re-scopes
  `not_run`+`failed`. "No automatic resume, ever" still holds at the JOB level — a job that
  finished INTERRUPTED is never later auto-resumed (only "continue as new job", a fresh
  submission); the bounded item-level retry above is a single, safe, in-flight extension of
  the SAME live dispatch pass, not a resume of a finished job.
- **v1.x #1 — error-class group retry** (landed): the triage landing's bulk-retry-the-group
  dispatches `POST /api/bulk/error-class` carrying the group's **coordinates only**
  (`signatureHash + algoVersion + processDefinitionKey [+ definitionVersion] [+ engineId]`,
  reason mandatory ≥10) — never a browser-enumerated ID list. The BFF re-resolves the
  FAILED members from the same capped signature scan the cards aggregate from and feeds
  them into the v1 machinery above (cap, rails, per-item report unchanged; RETRYING members
  are left to their remaining retries). Stale `algoVersion` ⇒ 409 refuse ("refresh the
  landing"); zero members ⇒ 409 `error-class-drained`, never a zero-item job; a degraded
  resolution leg ⇒ fail-closed 502; > 200 members ⇒ honest cap refusal (select-all-filter
  bulk below is the answer at that size). Tier-3 confirm (restated signature/scope/count +
  reason); PROD typed token = the **definition key** — deliberately not the count: the
  member list is re-resolved server-side at dispatch, so a typed count would attest a
  stale number. The envelope audit row records the group provenance
  (`errorClass`: signature, algoVersion, defKey:vN, resolvedCount, scanTruncated). The dialog says
  that protected cases are skipped, and the card keeps a line with the result of each retry started
  from it until it is dismissed: re-queued, skipped: protected, failed, and that re-queued is not
  yet repaired (#994).
  **`definitionVersion` is optional (#105 remainder):** each deployed version on the card
  keeps its own single-version "Retry group" button, and a definition with more than one
  deployed version additionally gets a "Retry group (all versions)" button that omits
  `definitionVersion` — the BFF then resolves the signature across every deployed version
  of the key in ONE job, rather than one `defKey:vN` slice at a time. The envelope
  provenance reads `defKey (all versions)` in that case, never a misleading `defKey:vnull`.
- **v1.x #2 — select-all-matching-filter + SSE progress** (landed): the results grid's
  filter scope (affordance when every visible row is selected, or standalone once a
  filtered search ran) dispatches `POST /api/bulk/filter` carrying the **`SearchRequest`
  criteria only** (verb ∈ v1 whitelist; reason mandatory ≥10; statuses must be explicit
  chips and must not include COMPLETED) — never a browser-enumerated ID list. The BFF
  re-executes the SAME search plan at execution time, **paged to exhaustion** (the grid's
  display page size is ignored), records the criteria + resolved composite-ID list in the
  envelope audit row BEFORE acting, then per-item fan-out on the v1 machinery. Query-bulk
  hard cap **5,000** (grid/error-class keep 200): over-cap ⇒ 400 refuse; zero matches ⇒
  409 `filter-drained`; a degraded engine ⇒ fail-closed 502; a **truncated failure-lane
  scan ⇒ refuse** (`filter-scan-truncated` — "all matching" must never silently be a
  subset; stricter than the error-class path, which stays scoped to one signature — one
  definition key, optionally one version — and records truncation as provenance rather
  than refusing). Filter-scope verbs derive from the status chips (intersection
  doctrine: a verb is offered only when every chip implies eligibility). When the chips
  block the retry and include FAILED (the error-card link's FAILED + RETRYING) and the role
  allows it, the bar offers **"Narrow to FAILED"**: it sets only the `status` URL param,
  every other criterion and param stays. The filter scope follows that one search, also
  while it loads; every other new search resets it to the checkbox selection. Tier-3 confirm
  restates the criteria + the snapshot count as context ("~N — applies to the
  server-resolved filter at execution, not this snapshot"); PROD typed token = the
  **definition key** (no key in the filter ⇒ the single prod engine id, else `ALL`) —
  never the raceable count.
- **Cohort migration** (`migrate-instance`, #496, ADMIN, tier 3): `POST /api/bulk/migrate`
  carrying **completed analysis ids only** (reason ≥10, ticket per policy, prod ⇒ typed count of
  the executable set) — never a browser-enumerated ID list. Items are each analysis's executable
  set (blockers never sent); a partial (`lowerBound`) or running analysis refuses. Per item: the
  full single-instance migrate rails with the analysis's `fromDefinitionId` + `activityStateDigest`
  as compare-and-set (moved ⇒ `skipped`), audit `migrate-instance/v2`; post-dispatch timeout ⇒
  `unknown`, Verify now re-reads the instance's definition id. Same pacing, protection skip,
  circuit pause and INTERRUPTED semantics as every other verb. "Continue as new job" for this verb
  accepts only the prior job's `not_run`/`failed` items. The selection, error-class and filter
  doors do not offer it. Detail: INSTANCE-MIGRATION.md §7.1.
- **Hierarchy migration** (`migrate-instance`, #497, ADMIN, tier 3): `POST
  /api/bulk/migrate-hierarchy` carrying a **stored plan id only**. Same verb, rails and outcome
  classes as cohort migration, plus an order: each item carries `level` (depth in the
  call-activity tree) and `parentInstanceId`; the deepest level is dispatched first and a level
  starts only when the level below is settled. An item whose child item did not settle `ok` is
  `not_run` naming that child and its cause. Exception: a `not_run` or `skipped` child that a
  read at dispatch shows no longer running, or already on its target, releases its parent —
  also when the child ended or was moved before its group was analysed. A `failed`, `unknown`
  or protected child never does. Before an item is sent its running children are read again; a
  running child that is not part of the plan (it started after the plan was stored) settles the
  item `not_run` naming that child, and so does a re-read that fails. A plan older than
  `inspector.hierarchy-plan-max-age` (default `PT24H`) is refused (`hierarchy-plan-expired`, 409)
  and deleted by the daily retention job. A job with blocked parents ends `COMPLETED` with `not_run` items;
  "Continue as new job" keeps the order and refuses a parent continued without its unresolved
  child (`hierarchy-child-unresolved`). Detail: INSTANCE-MIGRATION.md §7.2.
- **Case cohort migration** (`migrate-case`, #500, ADMIN, tier 3): `POST /api/bulk/migrate-cases`
  carrying **completed case analysis ids only**, with the same submit rails as cohort migration.
  The analysis is the single-case pre-check per case: a case holding a live plan item whose
  definition the target model lacks is a blocker and is never sent. Per item: the single-case
  `migrate-case` rails with the analysis's source definition and live plan-item set as
  compare-and-set (changed, ended or already on the target ⇒ `skipped`), audit `migrate-case/v1`.
  Verify now re-reads the case's definition id. Detail: INSTANCE-MIGRATION.md §7.3.
- **Engine protection & live progress** (v1.x #2, normative): dispatch fans out **per
  engine** — a per-engine in-flight permit pool (default 4, shared across concurrent jobs)
  plus a mandatory **250 ms stagger** between dispatch starts (`inspector.bulk.engine-permits`
  / `inspector.bulk.stagger-ms`) so a 5,000-item job trickles into the target async
  executor. Live progress is **SSE** (`GET /api/bulk/events`, session-cookie auth): id-only
  `bulk-job` events on every job transition + a 15 s `ping` heartbeat; the browser holds ONE
  app-scoped EventSource, refetches its own JSON debounced (~500 ms), and relaxes the drawer
  poll to a 30 s safety net while the stream is live (full v1 polling when offline). On BFF
  shutdown every stream is completed BEFORE the web server's graceful-shutdown phase (an
  open stream must not hold the grace period hostage); clients auto-reconnect.
- Outcome classes: `ok | failed | skipped (already resolved) | skipped (protected) |
  unknown | not_run` — a timed-out mutation is UNKNOWN, never auto-retried. Every UNKNOWN
  offers **"Verify now"** (R-SAFE-09): the BFF re-runs the verb's precondition predicate and
  reclassifies to `ok / still-pending / needs L3` with evidence; unresolved UNKNOWNs persist
  in the drawer and the shift report. Concurrent-operator rule (R-SEM-09): an engine 404/409
  on the target maps to `skipped (already resolved)`, enriched from the audit log with
  "handled by <user> at <ts>"; submitting a bulk that overlaps a RUNNING job (same signature
  or ID overlap) requires an explicit run-anyway naming the other job and its owner.
- A **persistent operations drawer** survives navigation; reports survive browser refresh
  (persisted server-side); failed items re-selectable for a targeted second pass. Bulk over
  a partial result set (engine down / truncation) is **blocked until explicitly
  acknowledged** ("billing-prod excluded — proceed anyway?").
- No cross-engine transactionality — stated in the UI, not just the docs.
- **Scope-filtered reads (S2, R-SAFE-17, issue #296):** the drawer's list/detail reads
  (`GET /api/bulk[/{id}]`) were the last fleet-wide bulk reads at the VIEWER floor. Under
  `inspector.security.scope-reads-enforced`, a job touching no readable engine is omitted from
  the list; a job spanning both a readable and an unreadable engine keeps appearing with its
  item list/tallies narrowed to the visible subset (never the full `engine:instance` target
  list); a detail read whose only items sit outside the caller's scope answers the same 404 as
  an unknown job id — existence is never leaked. Off ⇒ legacy fleet-wide reads.

## 8. Search & filtering (full list)

| Filter | Detail |
|---|---|
| Omnibox | any ID kind or business key, auto-resolved across engines (§4) |
| Target engines | multi-select; unreachable engines shown, labeled |
| Status | flag predicates: Active, Completed, Suspended, **Failed**, **Failing (retries left)** — with facet counts |
| Process definition | key or name; **definition version**; deployment time. The engine filter is the exact key. A typed **Definition key** may be part of a key or name (#871): on Search it is matched in the browser against the cached definition catalog — an exact key or no match is sent as typed, one match is replaced by its key, several are offered as a pick list and nothing is sent until one is picked. When the catalog is incomplete (an engine's list was capped or an engine did not answer), one match is offered as a pick list too instead of replacing the value, because the typed value may be a real key outside the list; every pick list also has a button that sends the value as typed. The request and the URL always carry an exact key; the Search click does not wait for the catalog |
| Timeframe | `startedAfter/Before` AND **failure time** (DLQ job `createTime`) — "failed in the last hour" must not depend on when the instance started |
| Business data | `businessKey` (exact, case counts) + `businessKeyLike` (contains; upper and lower case are the same where the engine can do that: measured on 7.1 and 8.0. 6.8 has no such filter: the exact case counts there and the result names the engine, `perEngine.businessKeyCaseSensitive`, #997), variables (name/operator/value, `like` supported). ⚠ Variable-value search hits typically-unindexed engine tables (`ACT_RU/HI_VARINST`): the form warns and nudges "narrow by definition"; a per-engine flag can require it. A filter on a **secret-named** variable (R-AUD-11) is refused with `secret-variable-filter` before any engine call, whatever the operation — each guess would reveal the value one row-count at a time, and the engine query has no existence-only operation to offer instead. On engines that silently drop the like-filter (6.3-era), `businessKeyLike` degrades to a per-engine error in the envelope — never silently unfiltered rows (ARCH §2.3) |
| Current activity | activity id/name contains |
| Error text | substring over exception snippets (BFF-side) |
| Error signature | `signatureHash` (+ `signatureAlgoVersion`) — the normalized-signature hash (R-SEM-03), the triage card's drill-down; BFF-side over the failure-lane scans as an EXACT match on the job row's own snippet hash. Since algo v2 a card's identity is always its snippet hash (#270), so the drill needs no stacktrace fetch and no sample budget, and can no longer return zero rows for a card that is currently failing. **`signatureAlgoVersion` binds the hash to the normalizer generation that minted it** (#279): a non-current generation matches nothing by construction, so the search short-circuits to zero-with-reason (`signatureGeneration` response field) without touching an engine; an absent stamp (legacy link) is assumed-unknown — still run, still advised (see §4) |
| Tenant | **not an operator-selectable filter**: the tenant is pinned per engine in the registry (`tenant-id`) and threaded into every engine query automatically — a multi-tenant engine is inspected through its registered tenant, never chosen ad hoc from the search form (`SearchRequest` deliberately has no tenant field) |

Not a search filter but the same engine-load rule (#784): the definition heat view never uses
the definition-wide activity query — it scans the whole activity table per page and the
engines silently ignore `startedAfter` / `processInstanceIds` on it (6.3, 6.8 and 7.1,
[DEFINITION-HEATMAP.md](DEFINITION-HEATMAP.md) §1.2, §3.1). It reads one activity page per
sampled instance by `processInstanceId`, on its own `AGGREGATE` lane (ARCH §2.2).

Combination rule unchanged: **AND between categories, OR within** — made visible by the
compiled-criteria echo. Saved views: curated system views + user-named views + recent
searches (§4 Stage 0; user-named views/recents are per-user server-backed as of v2/M4, system
views stay client-derived) + **team-published shared views** (v2, ★ built —
[SHARED-VIEWS.md](SHARED-VIEWS.md), R-SEM-24/R-SAFE-16): an operator/admin publishes curated
canon the team inherits, in a separate governed `shared_view` store (publish = snapshot-copy,
`covers()`-gated by scope). Read-visibility is **scoped declutter, NOT a security boundary**
(precedence System → Team → Private); a shared view whose scoped engine is later removed
renders **greyed-with-reason and never as a clean all-clear** (§4 Stage 0). Unpublish is a
**moderation verb**: a reason ≥10 is required from EVERY caller — the author included —
and is rendered first-class in the operations log (R-SAFE-16, usability W2 #3).
Hierarchy-aware: businessKey search finds the tree, not just the root — and the results
grid marks call-activity children (`↳ child`, parent id in the tooltip) so identically-keyed
tree rows stay distinguishable (R-UXQ-12 half, usability W2 #7).

## 9. Audit, notes & handover

- Append-only audit — normative schema (R-AUD-02): `audit_entry(id, correlationId,
  bulkJobId FK, user, ts, engineId, tenantId, instanceId, action, reason ≥10 chars,
  ticketId, payload jsonb — per-verb versioned schemas, e.g. edit-variable {name, scope,
  oldValue, newValue, valueType} — httpStatus, outcome, responseSnippet ≤32 KiB
  truncated+flagged, breakGlass, approvedBy)`; indexes `(engineId, instanceId, ts)` + `(ts)`;
  monthly range partitions. One row per bulk item + one for the envelope. Written whether
  the engine call succeeded or failed — and **fail-closed** (R-AUD-01): if the audit INSERT
  fails, a tier ≥1 mutation is not issued *(the v1 implementation is deliberately stricter:
  fail-closed applies to ALL tiers including 0 — an unaudited queue move is still an
  attribution hole, and R-AUD-01 states a floor, not a ceiling)*. Tier-1 variable edits are compare-and-set
  (R-SEM-09): the request carries `expectedOldValue`; mismatch ⇒ 409 + fresh re-render.
- **Data protection** (R-AUD-03): variable payloads in audit rows and notes are potentially
  personal data. Retention default 400 days with an audited purge; per-engine `audit-payload:
  full | redacted | metadata-only`; secret-name denylist → `«redacted»` (#741: names containing `password`, `passwd`, `secret`, `token`, `credential`, `apikey`/`api_key`/`api-key`, `authorization`, `bearer`, `cookie`, `private_key`/`privatekey` as a case-insensitive substring; `auth`, `pin`, `pwd`, `session` only as a whole word or a camelCase/snake_case/kebab-case/digit-boundary segment, so `userPin` and `PINCode` match and `shipping`, `author`, `oauth`/`OAuth` do not (an acronym needs ≥ 2 capitals) — `sessionCount` and `tokenizer` are accepted over-redactions; `inspector.secret-names.additional` adds segment-rule names, built-ins cannot be removed); payload bodies
  role-gated OPERATOR+; DB role INSERT/SELECT-only + per-row hash chaining, walked and
  recomputed by an ADMIN-only, audited verifier (`GET /api/admin/audit/integrity`, issue
  #304) — **stated precisely**: this is an unkeyed SHA-256 chain, so it detects tampering by
  anyone who cannot recompute the forward hashes (i.e. anyone without direct superuser write
  access to the audit Postgres), not an actor with full DB write access, who could tamper a row
  and re-derive every hash after it undetected. HMAC keying would close that gap and is
  tracked separately (issue #311, PO-gated); erasure = skeleton-preserving redaction. Details:
  OPERATIONS.md §6. Never logs secrets.
- **Secret-named variables in the read view** (R-AUD-11, #742): a variable whose name matches
  the R-AUD-03 secret-name rule is **masked for every role, VIEWER to ADMIN**, on every
  surface that carries a variable value — the instance ledger, the single-value read
  (`GET …/variables/{name}`, process and step-local scope), case variables, the sibling
  variable diff (both sides; `MASKED` instead of same/changed), restart previews, the raw-JSON
  export, and the DMN decision audit (a secret-named key is dropped from `inputVariables` and
  `decisionResult` and listed under `maskedVariables`, type kept). The wire form is `masked: true` with **no value** (never a placeholder string that
  could pass for one), no size/truncation facts (they leak the length), the type kept. A search
  filter on such a variable is refused (`secret-variable-filter`, §8), and so is a migration
  cohort filter on one (same code); the action cURL render
  replaces its new value and any `expectedOldValue` with a placeholder that says so.
  **Edit-variable keeps working:** the masked single-value read (and each case-variables row)
  carries an opaque `valueToken` — a keyed HMAC-SHA256 of engine + scope id + name + value,
  key random per BFF process, so it reveals nothing and does not compare across variables; the
  edit sends `expectedValueToken` and the BFF compares tokens server-side. An `expectedOldValue`
  on a secret-named variable is refused (`secret-variable-needs-token`) — a CAS on a guessed
  value would be an oracle. Preview, outcome message, 409 (`masked: true`, neither value) and
  audit row show neither the old nor the new value; a BFF restart invalidates tokens (the edit
  then 409s and the operator re-opens the editor). **Known limit:** name-based and top-level
  only — a json variable `config` holding a `password` key is **not** masked. One masked
  value can be revealed, audited, per R-AUD-12.
- **Audited reveal of one secret-named value** (R-AUD-12, #743): `POST …/variables/{name}/reveal`
  (instance, `?executionId=` for step-local, and the case twin) returns ONE secret-named
  variable's unmasked value, `Cache-Control: no-store`, never a GET. Rules:
  - **Tier:** OPERATOR and above on that engine; VIEWER and RESPONDER get the verbs'
    `rbac-denied` 403. Under `scope-reads-enforced` an out-of-scope engine is refused (403).
  - **Only masked values:** a name that is not secret-named ⇒ 400 `variable-not-secret` (its
    value is already shown); an unknown variable ⇒ the read's 404. Running instances only (the
    single-value read is runtime-scoped). A step-local `executionId` must belong to the instance
    in the path, else 400 `execution-instance-mismatch` (audited) — the row always names the
    instance the value came from.
  - **Audit, fail-closed:** every reveal is an audit row `reveal-variable` — actor, time,
    engine, instance (or case), payload `name`/`scope`/`executionId`/`scopeType`, reason,
    outcome — and **never the value** (not in the row, the outcome message, the logs or an
    error body). The row is written (PENDING) before the engine read and closed `ok` before the
    value is returned: no row ⇒ 503 `audit-unavailable`, a failed close ⇒ 500, no value either
    way. Refused attempts after the door (tier, scope, not-secret, reason, not found) close the
    row `failed` with their status; a caller with no role on the engine at all is refused at the
    door like every read. It shows in the Ops log and the instance's audit trail.
  - **Reason:** optional free text; **required (≥ 10 characters) on a `prod` engine** — the
    tier-1 reason ladder of §6 (`reason-required` / `reason-too-short`).
  - **Rate limit:** `inspector.reveal.max-per-minute` reveals per user per 60-second window
    (default 10, 1–1000); past it ⇒ 429 `reveal-rate-limited`, no value; the breach is audited
    once per window (`failed`, 429), not per refused call.
  - **Not retried, not bulk, not elsewhere:** one engine read, never retried; no bulk reveal;
    the raw-JSON export, Compare, search and the agent surface (AGENTIC-ACCESS) never reveal.
  - **SPA:** a real "Reveal" button (accessible name *Reveal <name>*) beside the hidden value,
    disabled with the visible reason for tiers that may not; on prod a small dialog asks for the
    reason. The value lives in that component's state only — not the query cache — and is gone
    on hide, unmount or navigation; a copy button sits beside it.
- Surfaced four ways: **per-instance tab** (what did the last shift try), **global
  operations log** page (filterable by actor/action/engine/ticketId/time — the window is a
  date + time pair per bound with quick ranges for the last 1 h / 24 h / 7 d, and a bound that
  is no valid instant shows an error at its field and is never sent — with a streaming
  **CSV export** over the same filters — R-AUD-08; formula-escaped per R-OPS-08, skeleton
  columns only: payload/response bodies stay role-gated in the app per R-AUD-03), **recent
  operations** on the triage landing, and the **shift report** (R-AUD-05): a "My shift (last 8 h)"
  preset (current user, since shift start = last 8 h; like every filter of this page it is
  written to the URL, so a reload or a pasted link shows the same log) + one-click plain-text export
  ("Copy shift report", UTC ISO timestamps), UNKNOWN outcomes grouped first under
  NEEDS VERIFICATION. An `ok` single-instance retry (`retry-job`) whose instance has a
  dead-letter job now is listed there too, as "re-queued, failed again (instance has a
  dead-letter job now)" — a signal from the instance jobs read, not proof the same job failed.
  At most 20 distinct instances are checked per page load; retries beyond the cap, or whose
  read failed or has not answered, are stated as a count ("N re-queued retries not checked
  for a new failure — verify by hand"). The same answer stands next to "re-queued" in the Outcome
  column of the operations log and of the per-instance tab (#1000): "failed again", "no dead-letter
  job now", "could not check" (the read failed) or "not checked" (beyond the 20), with the time of
  the check and a "Check again" button; there is no polling. Audit rows are not rewritten. **Scope-filtered reads (S2, R-SAFE-17, issue #296):** the global
  operations log and its CSV export were the last fleet-wide reads at the VIEWER floor — under
  `inspector.security.scope-reads-enforced` they narrow to the caller's readable engines (an
  `_inspector` config-event row then requires fleet ADMIN); off ⇒ legacy fleet-wide reads
  (ARCHITECTURE §4/§5). **The target of a configuration action (#995)** is read from its stored
  payload, for display only — the row and the integrity chain stay as written: the protected case
  (`engine:instance`, linked), the protected definition, the registry engine, the access group (to
  an ADMIN only, like the payload), else "Inspector settings"; the page, the `target` column of the
  CSV and the shift report use the same words, never the raw `_inspector`. For an engine the caller
  may not read, the target says only that, and the payload stays hidden from an ADMIN too.
- **Notes** per composite ID (BFF-owned; author + timestamp; "has notes" grid marker).
  Copy-for-ticket includes the latest note + a one-line actions-taken summary (R-AUD-06);
  a group-level copy-for-ticket exists on Stage 0 (v1.x). Reasons carry an optional
  (per-deployment requirable) **ticketId**, regex-validated and linkified via
  `ticket-url-template` (R-AUD-07) — captured by an optional "Ticket ID" field on every
  reason-bearing confirm dialog (destructive modal, edit-variable verify, bulk submits);
  bulk completion can fire a signed webhook (v1.x). The incident ledger sends a signed
  webhook event per transition (OPEN, REGRESSED, RESOLVED, REOPENED), at most one per episode
  and transition, plus one GREW event per acknowledgement when an acknowledged error group
  grows past the resurface threshold, when `inspector.incident-webhook` is configured (above
  `inspector.incident-webhook.storm-cap-per-minute`, default 20, one digest event replaces the
  cycle's single opening events and names their episodes; RESOLVED is always sent as a single
  event, at most the cap per cycle; 0 turns the digest off): whitelisted payload, URL and
  secret by env ref, https to an allowlisted host only, three tries, never blocks the ledger
  (OPERATIONS §5).
- **Watchlist** (R-BAU-05, v1.x): per-user pinned composite IDs as a landing panel with
  changed-since-last-seen indication; with the start-of-shift delta ("changes since
  <marker>") and future maintenance snapshots, it shares ONE count-snapshot store.
- IBM BAW ships no admin-action audit trail at all — this is a headline differentiator.
- **Attribution tradeoff (explicit)**: because the BFF calls engines with a shared service
  account, Flowable's own history tables attribute every mutation to that account — **the
  BFF audit log is the only authoritative source of WHO acted**. Investigations must start
  here, not in `ACT_HI_*`. Where the engine deployment is ours (flap), the optional
  `X-Forwarded-User` header + engine-side interceptor restores native attribution
  (ARCHITECTURE §6); it is a per-engine bonus, never relied upon. Surfaced in-product
  (R-AUD-09) as a static info caveat on the per-instance Audit tab AND the operations-log
  header: "Engine-side history attributes these actions to the shared service account —
  this log is the authoritative WHO."

## 10. Tech stack (decided — ADR-001, see [DESIGN-REVIEW.md](DESIGN-REVIEW.md))

Confirmed after an architect review and a Claude-expert review (most implementation is done
by an AI coding agent): the two hard problems live in different halves, and each half gets
the strongest available tool. **Rejected:** all-Spring Thymeleaf/htmx (the UI is SPA-shaped:
grid selection driving wizards, diagram↔tab sync, URL state, operations drawer — and
server-rendered templates deny the agent its Playwright feedback loop); full-stack
TypeScript/NestJS (runner-up: loses Spring Security's OIDC/session/RBAC maturity, team depth,
and would rewrite working M1/M2 code for no capability gain); Go/FastAPI/Kotlin (no axis won).

- **Backend:** **Java 25 (LTS) / Spring Boot 4.2.x** / Maven
  (+ enforcer, `mvnw`). `RestClient` per engine over `JdkClientHttpRequestFactory` with
  registry timeouts — blocking-by-design, **no WebFlux**. JSON is Jackson 2
  (`spring-boot-jackson2`, `preferred-json-mapper=jackson2`); that bridge is removed in Boot 4.3.
  **springdoc 3.3.x**. **Resilience4j** circuit breaker +
  bulkhead per engine around every outbound call (§2 do-no-harm); **Caffeine** short-lived
  cache for the triage aggregations. **Virtual threads**
  (`spring.threads.virtual.enabled=true`; virtual-thread-per-task executor + per-engine
  `Semaphore` for fan-out and bulk dispatch; no preview APIs). Spring Data JPA + **Flyway**
  + Postgres 16 (audit repository insert-only). Spring Security **dual profile**: form/basic
  (dev) / OIDC via `oauth2-client` (prod), one `GrantedAuthoritiesMapper` claim→role,
  `@PreAuthorize` mirroring the guard ladder, cookie CSRF for the SPA. SSE via `SseEmitter`.
- **Contract:** springdoc-openapi from the Java record DTOs (single source of truth),
  served at `/v3/api-docs` (key-ordered, fixed info version → deterministic output) →
  **`openapi-typescript`** generated `frontend/src/api/schema.d.ts` (`npm run gen:api`
  against a running BFF) + the singleton `openapi-fetch` client, committed; CI regenerates
  and **fails on diff** — cross-language drift is a build failure *(the drift gate is live
  in CI: the workflow boots the real BFF, regenerates `schema.d.ts`, and fails on any diff)*.
- **Frontend:** React 19 (≥19.2.7) + TypeScript **5.9.3** `strict` + Vite (Node 24 LTS, npm).
  **TypeScript 7 hold (#458):** 7.0.2 was not adopted. `tsc` reports TS2882 on CSS side-effect
  imports, and `typescript-eslint`@8.62.1 crashes (`ts.Extension` is absent on the native
  compiler; peer `typescript <6.1.0`). Upstream:
  [typescript-eslint#10940](https://github.com/typescript-eslint/typescript-eslint/issues/10940).
  **TanStack
  Query v5** — polling drives all v1 liveness (health strip, drawer); **SSE arrives in v1.x
  with tracked bulk** (R-SEM-14 resolves the earlier v1/v1.x ambiguity; lifecycle contract —
  heartbeat, session binding, id-only events, documented event catalog — lands with it).
  React Router v8 (≥8.3.0; `RouterProvider` imports from `react-router/dom`, everything else
  from `react-router` — the v8 package-split) + typed search-param codec. Zustand only when
  the operations drawer
  lands. **AG Grid Community ONLY** (ADR-002 / R-GOV-05): the v1 grid is designed against
  Community features (selection count = custom footer; ID copy = copy buttons; filtering in
  the search rail — no Enterprise status bar/set filters/range selection/context menu); CI
  fails on an `ag-grid-enterprise` import; Enterprise, if ever proposed, is a costed
  decision. bpmn-js (`NavigatedViewer` at M3): **the bpmn.io watermark must not be removed —
  license term.** **CodeMirror 6** (`@codemirror/lang-json` + lint) is the variable
  editor's source-mode component (§4a) — chosen for parse-error line/col location, bracket
  matching and folding on multi-KiB payloads; shipped as a **lazy route-level chunk** so
  form-mode-only operators never download it; Monaco rejected (multi-MB + worker plumbing),
  bare textarea rejected (no error location). All user-facing strings live in one message
  catalog per side; all
  date/number formatting through one shared formatter (R-UXQ-07); semantic color tokens
  from day one (dark theme lands v1.x, R-UXQ-08).
- **Testing:** JUnit 5/AssertJ/Mockito · **WireMock** for engine stubs (timeouts, 5xx,
  truncated DLQ, version cliffs — the load-bearing layer) · Testcontainers Postgres ·
  `@WebMvcTest` + `spring-security-test` for per-endpoint RBAC/guard tiers · Vitest + RTL +
  MSW (reusing OpenAPI types) · **Playwright** E2E against the full compose stack (smoke in
  PR CI, matrix nightly) — Playwright is also the agent's autonomous visual feedback loop.
- **Test data (staged, normative):** three stages, each with hard rules —
  **S1 synthetic** (fixture builders + stub payloads; allowed only for pure logic and
  client-fault shapes incl. scale that must never be seeded for real; forbidden for
  join/status/paging semantics), **S2 engine-generated** (all engine semantics proven
  against data generated strictly over REST on the dockerized compose profiles; captured
  corpora committed with the engine image tag, re-captured on bump), **S3 production
  read-only** (prod engines are observation-only validation targets — never seeded, never
  mutated, never load-tested; prod payloads enter the repo only via the sanitized
  golden-corpus pipeline). Rules: TEST-STRATEGY §10; scenario + fixture catalog:
  [TEST-SCENARIOS.md](TEST-SCENARIOS.md) (`TS-*`/`FIX-*` IDs, per-scenario stage tags).
- **Lint/format as CI hard failures** (essential when an agent writes most code): Spotless
  (palantir-java-format) · ESLint strict-type-checked + Prettier.
- **Packaging:** one image, multi-stage (Vite build → jar `static/` → `temurin:21-jre`
  layered jar). One origin, one session. No GraalVM native.
- **Agent ergonomics** (from the Claude-expert review): repo `CLAUDE.md` with **scoped**
  build/test commands (`mvn -o test -Dtest=…`, never the full suite in the loop), pinned
  version floors (Boot ≥3.5, React ≥19.2.7, TS 5.9.3 — 7.x held, #458), and the `.claude/skills/*` doctrine set.
- **Dev harness:** dockerized `flowable-rest` engines in **three compose profiles** —
  current 6.x, one pre-6.4/6.5 image (capability cliffs: change-state 6.4+, migration ~6.5+,
  external-worker jobs 6.8+, `scopeType` ~6.8+), and a **Flowable 7.x profile** (the flap
  companion app embeds Flowable 7 — see ARCHITECTURE §6). CI also runs
  `flowable/flowable-rest:7.2.0` (`flowable-72`) and `:8.0.0` (`flowable-80`): on 2026-10-23
  `version` was `7.2.0` and `8.0.0`, and `changeState`, `migration`, `externalWorkerJobs`,
  `scopeType`, and `activityHistory` were all true. Cliffs are exercised in CI, not
  discovered in prod. The 7.x profile exists for more than capability flags: Flowable 7 is
  a Spring Boot 3 / Jakarta baseline shift, and **standard Spring error responses changed
  shape** — the BFF's error-handling interceptors, and specifically the exception-snippet
  parsing that feeds the Stage 0 error-class grouping, are validated against 7.x error JSON
  in CI so the normalizer never silently degrades to "unparseable" groups.

## 10a. UX quality standards (R-UXQ-01…07 — CI-enforced where automatable)

- **Accessibility — WCAG 2.2 AA.** The four 2.2 deltas are held by tests (#955, #956): a
  button, select or text field is at least 24 px tall (2.5.8; checkboxes and radio buttons
  keep the browser's size); a control focused with the keyboard is never under the closed
  Operations bar (2.4.11); no stylesheet sets text below 11 px; a disabled button's label
  keeps 4.5:1 in both themes, because a gated action is shown disabled next to its reason.
  Not claimed: reflow at 320 px (1.4.10) — the product is a desktop tool without a phone layout.
  Color never carries meaning alone: environment bands
  co-render the literal `PROD/TEST/DEV` token + distinct border styles; status chips keep
  text at every density; diagram markers use shape+glyph (dead-letter = ⚠ badge), the
  sibling diff differentiates by stroke style + endpoint glyphs, not red/green hue.
  Execution overlay (#677): route taken = 3 px stroke (+ `×N` badge), completed = tinted
  fill + `✓` glyph, armed-not-taken = dashed outline, duration = text badge (`slowest` in
  words); every glyph is `role="img"` + `aria-label`; an unrecorded route (#729) is said
  in a text notice, not by the missing stroke alone.
  Definition heat (#785, Heat tab): a text badge inside the shape (bottom 4, right 4, clear of
  every glyph above; tasks, sub-processes, call activities; on a catch event an event gateway
  armed without firing it sits centred above the circle, at most 120 px wide) carries the
  figure (`avg 1.2 s · 62 %`), the tier word (`dominant` / `warm`) and `armed in N, taken in
  M`; the tier is also a border (heavy solid, solid, dashed). The
  sample size, drops with reasons, `asOf`, the partial badge, and the no-route / no-activity-
  history / unreadable-model / no-finished-instances states are all text; a refused refresh
  shows the server's `refreshThrottledUntil`.
  Contrast 4.5:1 text / 3:1 non-text. Every diagram-borne fact has a keyboard-focusable
  textual twin (activity summary list with synced selection); canvas is `role="img"` with a
  generated summary. AG Grid: full keyboard nav; row-open is never mouse-only — Enter on
  the focused row/cell opens the instance detail through the same handler as double-click,
  with a visible hint beside the grid; row actions never hover-only. Detail tabs are an
  ARIA-APG tablist: roving tabindex, ArrowLeft/ArrowRight (wrapping) + Home/End move focus,
  activation stays manual. After every route change focus lands on the new route's main
  heading or nearest surviving landmark — never `<body>`. Modals: focus trapped,
  cancel-focused, Esc per tier, focus returns to invoker or nearest survivor.
  ⌘K / Ctrl+K focuses the header omnibox from anywhere; `?` opens the shortcut list.
  Detail routes show a URL-derived breadcrumb (engine › definition › version › instance,
  Cases › engine › case, Admin › Engines). Keyboard-only path LENGTH is a first-class concern, served by skip controls (the
  standard off-screen-until-focused pattern): a shell-level "Skip to main content" link
  bypasses the header gauntlet on every page, and the instance detail page — only while
  the instance actually holds dead-letter jobs — renders a "Skip to failed job" control
  as its first focusable, which opens Errors & Jobs and hands focus straight to the
  failed job's Retry action (without ever stealing focus if the user has Tab'd on
  meanwhile), so the common FIND→FIX retry arc costs a handful of key presses instead
  of a full linear Tab traversal of the vitals header, diagram and tablist.
  **axe runs inside the Playwright suite as a CI hard failure.**
  In dark theme the BPMN/CMMN canvas recolours shapes, labels, flows and arrowheads from the theme tokens (labels ≥ 4.5:1, flows ≥ 3:1 on the canvas) while the state markers (active, dead-letter, selected, diff) stay distinguishable on top (#674).
- **Time.** Absolute timestamp + explicit offset + relative age, everywhere; user-selected
  display TZ (default browser-local, one-click UTC); "next retry" adds a countdown.
  Machine-facing text — copy-for-ticket, cURL, audit, exports — is **always UTC ISO-8601**.
- **Zero states** — five distinct, non-interchangeable: no-engines (setup guide),
  all-engines-down (full error state, never calm zero-counts), true zero (positive statement
  + criteria echo), **zero-under-partial-coverage** ("0 shown — billing-prod unreachable;
  this is NOT a confirmed zero"), zero failures (explicit positive; doubles as first-run
  orientation with a dismissible omnibox hint).
- **Message style.** Every message = [what happened] + [why/which gate] + [next move];
  names the concrete object; engine-origin text quoted and attributed, visually distinct
  from BFF prose; no bare Success/Failed; no HTTP code without a plain-language line;
  no humor, no apology theater — the 3am rule. Not-found copy is coverage-parameterized:
  definitive ("resolved against N of N engines — confirmed not-found") when every engine
  answered, hedged ("the engine may be unreachable") ONLY under real partial coverage —
  never both at once (usability W2 #4). A coverage claim ("resolved against N of N
  engines", "confirmed zero across N engines", "clean on every reachable engine") counts and
  names the registered-but-excluded engines IN THE SAME SENTENCE — e.g. "(2 more registered
  engines not checked: eng-c [disabled] — see Engines)" — never only in a separate panel
  (#236: a wrong "does not exist" answer closes a real ticket, so the sentence alone must
  reveal the check was not exhaustive). Counts name their unit wherever the two families
  co-render: job-lane numbers say **jobs**, status tiles and drill totals say **instances**
  (usability W2 #7 — 36+13 jobs vs 46+7 instances must never read as comparable).
  Independently-computed counts over the same apparent scope carry a measurement qualifier:
  cached Stage-0 counts stamp their aggregation time ("as of …", #209), a page-capped grid
  total says "loaded so far" (a complete count stays bare — no hedge noise), and the bulk
  filter-scope `~N` discloses that it is the uncapped engine-reported match total and can
  differ from the grid's fetched-row count (#244) — three honestly different numbers, never
  three bare ones presented as one measurement. **FAILED tile vs FAILED grid (#630):** the
  Stage-0 FAILED tile counts instances that hold a dead-letter job themselves ("N instances
  with a dead-letter job"); the grid's FAILED predicate is `hasDeadLetterJobs ∨
  failedInSubprocess` (§3), so its drill-through also lists the call-activity parents whose
  dead-letter sits in a child. Both are right; the grid headline splits them out of the
  loaded rows' flags ("FAILED: 50 with a dead-letter job + 12 parents failed in subprocess",
  shown only when a parent row is present), and Stage 0 gains no engine query for it.
- **Notification budget.** Modals: user-initiated only. Banners: ambient degradation, one
  per scope, update-in-place, never stacked. Toasts: own-action outcomes only, max 3,
  overflow collapses to the drawer, never the sole record. Passive surfaces update silently,
  never steal focus, never mutate a grid with selected rows. Bulk jobs toast exactly twice.
- **List pages.** A list page is built from the list kit: `DataTable` (caption, client sort
  with `aria-sort`, sticky header, empty row), `QueryState` (loading, error with Retry,
  empty), `useUrlFilters` with `useDebouncedValue` (filters and sort in the URL, 400 ms
  debounce) and `Ts` for timestamps. The AG Grid search and audit grids are not part of it.
  Hand-rolled `<table>` markup is a guarded burn-down: `rawTableGuard.test.ts` fails on a new
  one and on a stale line in `frontend/src/components/rawTables.ts`.
- **Language:** English-only, deliberately (see §11).

## 11. Non-goals & explicitly rejected (with reasons)

- No BPMN editing and no deployment **upload** (decision #505, 2026-10-22: Hub's `.bar`/`.zip` upload stays out). Reading the definition and deployment catalogs and deleting a deployment are in scope (#483). No engine-DB access (unchanged).
- No cross-engine transactional bulk (unchanged) and no fake global pagination (unchanged).
- **No query language** — Flowable's query REST has no OR-across-fields/boolean nesting; a
  grammar would either lie or duplicate the form. The compiled-criteria echo + copy-as-cURL
  delivers the teaching/scripting value without owning a parser. Scope of the rejection
  (R-L3-04): it forbids a query *language*, not the engine's own query surface — the v1.x
  **forensic passthrough** forwards a raw request body to an enumerated set of read-only
  historic-query endpoints (ADMIN, audited, size-capped, rate-limited, breaker-wrapped).
  This honors the whitelist invariant: the whitelist constrains reachable state transitions
  (none, read-only) and RBAC constrains who; what it cannot constrain is query cost — so the
  mitigation is timeout + rate limit + the §8 cost warning, not body inspection.
- **English-only UI, deliberately** (R-UXQ-07) — the operator audience works in English and
  engine error text is English regardless. Hedges that stay mandatory: one string catalog
  per side, one shared formatter. Full localization is COULD-v2, demand-driven.
- **No Temporal-style reset**, no engine-verified modification preview. Timer reschedule exists on Flowable 7+ (`action: reschedule`); 6.x greys it.
  no per-retry Gantt gaps, no async-executor thread internals — the REST API cannot honestly
  provide them; nearest honest equivalents are documented per verb.
- **CMMN out of scope for v1** (jobs filtered from every join; `scopeType` carried in DTOs
  so v2 case support is additive).
- No WebSockets/MQTT; no per-component polling.

## 12. Release train (re-cut per R-GOV-07; every item cites the register IDs it discharges)

- **v1 (must ship, gated by §13):** corrected status join + RETRYING tier + hierarchy
  roll-up + explain-status evidence (landed — usability W3-4, R-L3-01); triage landing incl.
  acknowledge (landed — usability W3-2, R-BAU-01) + leak views (landed — usability W3-3,
  R-BAU-02/R-SEM-05) + badged counts; omnibox; URL state + deep
  links; full-page detail (vitals, read-only
  diagram, tabs, form-first variable ledger + editor (§4a), raw-JSON links); **verbs:
  tiers 0–1 + suspend/activate +
  suspend-definition + terminate/delete + deadletter-delete** with reversibility badges +
  plain-language labels + tier-0 friction floor; RESPONDER role + per-verb grants +
  protected instances + read-only engine mode; grid-selection bulk as a persisted tracked
  job with the full outcome-class set; audit (normative schema, fail-closed, retention/PII
  controls, correlationId, ticketId column, approval-schema hooks) + notes + shift report +
  audit CSV export; break-glass; Postgres; dual auth + session policy; disabled-with-reason;
  UX quality standards (§10a); OPERATIONS.md MUSTs; TEST-STRATEGY gates.
- **v1.1 (first fast-follow, entry criterion: ≥N audited pilot incidents unresolvable with
  tier 0–1):** change-state / rerun-from-activity / restart-as-new (the former M5), with
  their guardrails.
- **v1.x** — **sequencing authority: `docs/IMPLEMENTATION-PLAN.md` §"v1.x — fast follows" is
  the single source of truth for order and scope; this list is the product-rationale view and
  defers to it.** (Max one in flight alongside pilot support; each names its KPI/trigger. This
  ordering was reconciled to the plan — the *proposal inbox* and *error-class annotations*
  items, numbered #3/#4 in an earlier draft, are deliberately sequenced **after** the numbered
  fast-follows now and moved to the unscheduled list below.)
  1. error-class bulk-retry from the landing group (pre-committed pilot gap) — **landed**;
  2. select-all-matching-filter bulk + SSE progress + operations drawer + drain — **landed**;
  3. named saved views; column chooser + density + dark theme (saved views, dark theme,
     grid density, grid column chooser, and saved-views column-visibility capture all
     **landed** — issue #104, #197);
  4. timeline polish — **call-activity sub-lanes only** (failing async node synthesized from
     the live job lanes; `FAILED`/`RETRYING` live annotation). Job-lane trend sparklines were
     **descoped to v2** — they need the R-BAU-08 snapshot/time-series store, absent in v1;
  5. sibling diff (§5.2 — trigger: ≥5 "why did this one fail" investigations/month, probed
     via a stub affordance) — **landed**;
  6. task reassign / return-to-team + **"Show as cURL"** on the action modals — **landed
     (v1.x #6)**. NOTE: an earlier draft paired reassign with person-centric task search
     ("never apart"); that coupling was relaxed — reassign/return-to-team shipped with the
     cURL-honesty affordance first, and person-centric task search **landed as the follow-up
     (#99, §4d)**: reassign is reachable from the instance Tasks tab, and finding a person's
     tasks across engines now has its own `/tasks` route feeding the same verbs;
  7. external-worker job view (capability-gated, 6.8+) — **landed (v1.x #7)**: the fifth
     read-only job lane (lock owner / expiration / retries / exception) + vitals count, sourced
     from the External Worker REST API's `/external-job-api/jobs` sibling context (the
     management API has no external-worker endpoint); pre-6.8 engines refuse in the BFF and hide
     the lane in the UI.
  - **Not yet scheduled in the plan** (candidate v1.x/v2, sequenced after the numbered list —
    ordered differently from earlier drafts): second-person approval / proposal inbox (hooks
    already in v1 schema); error-class annotations + endorsed verbs + group-level
    copy-for-ticket; watchlist + start-of-shift delta (one snapshot store); suspend
    reason/review-by; business summary; timers-due-in-window; ops reporting; support bundle;
    forensic passthrough; stacktrace ergonomics; engine advisories; secret-rotation file refs;
    clock-skew badges; capability invalidation; CSV export; print styles; bulk-completion
    webhook (the incident webhook has landed, §9).
- **v2 — landed:** migration at scale (cohort analysis, hierarchy-aware batch migration of
  process instances and cases, mapping editor — #482) and definition version comparison
  (element-level diff of two versions on the diagram — #503).
- **v2 (demand-driven, still pending):** **remediation playbooks (§5.1 — build trigger
  R-GOV-08)**, CMMN
  (Phases 0–3 shipped — scope counting/drill, the read-only case detail route, and the case
  dead-letter retry/delete verbs, R-SEM-20/§5.3, docs/CMMN-CASE-DETAIL-PHASE-2.md; further
  phases pending), maintenance snapshots + volume trends, training mode, capability overrides.
- **v2 — SHIPPED (built directly on panel-review consensus rather than a fired demand signal;
  historical trigger framing retained for provenance):** **registry CRUD** (runtime engine
  lifecycle — SPEC §4b, the R-OPS-13/R-OPS-15/R-SAFE-13 SSRF + governance rails; S1–S5 landed,
  [REGISTRY-CRUD.md](REGISTRY-CRUD.md); S4b four-eyes on dangerous writes + connect-time
  IP-pinning landed, issue #91), **shared server-side (team) views** (an operator/admin
  publishes curated canon the team inherits — S1–S6 landed, [SHARED-VIEWS.md](SHARED-VIEWS.md),
  R-SEM-24/R-SAFE-16; separate governed `shared_view` store, snapshot-copy publish,
  `covers()`-gated by scope, `overlaps()`-scoped read-visibility as declutter, replay-time
  dangling-canon honesty; the stated build trigger — distinct owners repeatedly re-creating the
  same canonical `search` string — was never instrumented, the panel approved building directly),
  **k-way-merge deep paging** (cursor-based browsing of the globally-sorted merged stream — ★
  FEATURE COMPLETE, S0–S5 landed + S6 per-lane exhausted-vs-capped honesty (#273, 2026-07-20),
  [KWAY-PAGING.md](KWAY-PAGING.md), R-SEM-22/23, R-NFR-08; the
  stated build trigger — operators repeatedly hitting `perEngine.total > fetched` on a
  time-sorted search without narrowing — was superseded by the P0 wire-shape spike going ahead
  and building ✅; R-SEM-23, the deterministic total-order fix, shipped as a standalone MUST).
- **v2/M4 job-lane trend sparklines — SHIPPED (R-BAU-08):** each Stage-0 status tile carries a
  small trend line of that lane's recent count history, read from the snapshot store (a scheduled
  sampler persists per-engine, per-lane Stage-0 counts to Postgres on a thin background engine
  lane), so the trend reads never touch the live engine. A lane with no history shows no line
  (never a fabricated flat trend); the line's shape + an accessible label carry the meaning, hue
  only echoes the lane chip.
- **v2 Incident Ledger — SHIPPED (R-BAU-10):** the persisted failure-class lifecycle of §4e —
  `/incidents` list + detail (VIEWER floor), `OPEN → RESOLVED → REGRESSED` with the
  zero-state-gated regression, per-episode MTTR, the truncation-honest occurrence timeline,
  resolve/reopen as audited config events with the opt-in also-acknowledge; ingestion
  piggybacks the R-BAU-08 sampler cycle (zero new engine calls). S1–S5 landed 2026-07-19
  ([INCIDENT-LEDGER.md](INCIDENT-LEDGER.md)).

## 13. Success metrics & v1 release gate (R-GOV-01/02)

- **KPIs (computed from BFF data; instrumented in the M4 audit schema):** weekly active
  operators per role; incident sessions; **time-to-first-fix** (first FAILED-filtered
  search/triage click → first tier-0/1 verb with outcome `ok` on the same instance); % of
  dead-letter jobs resolved via the tool; deep-link opens from tickets. MTTR baseline is
  captured from the ticket system for ≥2 incident classes **before** pilot start.
- **Pilot exit target (testable):** ≥60% of workflow P1/P2 tickets in the pilot month show
  tool audit activity AND median time-to-first-fix < 15 min.
- **v1 release gate:** security sign-off by a named function (whitelist, secrets,
  guard-bypass attempts — TEST-STRATEGY §5); performance budget green in CI (R-NFR-02
  against the reference dataset); operator quick-start + audit-attribution onboarding doc
  delivered; named operating owner + restart/recovery expectations accepted by the support
  team lead; data-classification one-pager approved; zero open Sev1/Sev2.

## Change log
- **v3.7** — Incident Ledger **SHIPPED** (§4e header + §12 release train: S1–S5 all landed
  2026-07-19 — ledger substrate, read API, resolve/reopen lifecycle verbs, `/incidents`
  frontend, hardening/close-out; [INCIDENT-LEDGER.md](INCIDENT-LEDGER.md) status BUILT).
  Currency sweep: the OpenAPI drift gate is recorded as live in CI (§10 — it boots the real
  BFF and fails on `schema.d.ts` diff); CMMN §12 entry corrected to Phases 0–3 shipped
  (case detail route + case dead-letter verbs, §5.3). New user-facing documentation set:
  [PRODUCT-GUIDE.md](PRODUCT-GUIDE.md) (the operator-facing product manual) +
  `docs/tutorials/` (eight task-based walkthroughs against the demo deployment) — docs
  only, no behavior change.
- **v3.6** — Incident Ledger designed (§4e, R-BAU-10, [INCIDENT-LEDGER.md](INCIDENT-LEDGER.md)):
  persisted failure-class lifecycle over the R-SEM-03 fingerprint — incidents
  (OPEN/RESOLVED/REGRESSED with zero-state-gated regression), episodes (per-cycle MTTR),
  occurrence time-series (truncation-honest sparklines, 400d drop-partition), resolve/
  reopen as audited config-events with opt-in also-acknowledge; ingestion piggybacks the
  R-BAU-08 sampler (zero new engine calls; ARCHITECTURE §2.7). Panel-reviewed by three
  models (architecture / data-model / product seats), all APPROVE-WITH-CHANGES, changes
  folded in.
- **v3.5** — M3 detail-data backend landed: Stage 0 status counts gain synthesized
  FAILED/RETRYING keys (§4 Stage 0 — distinct-instance counts from the failure-lane scans,
  FAILED precedence, lower-bound under truncation); search gains `definitionVersion`
  (native pushdown via the concrete per-engine definition id) and `signatureHash` (§8 —
  BFF-side with the refinement bridge); `GET /api/resolve` and the Stage 2 detail
  resources (`vitals`/`diagram`/`variables[/{name}]`/`jobs[+stacktrace]`/`hierarchy`/
  `timeline`) specified in ARCHITECTURE §4. Wire truth recorded there: a dead-lettered
  async task has no unfinished historic activity row — current activities are the union
  of unfinished activities and runtime execution positions.
- **v3.4** — M4 backend implementation note (§9): fail-closed (R-AUD-01) is applied to ALL
  tiers including 0 in v1 — the spec floor (tier ≥1) stays normative, the implementation
  is deliberately stricter. New definition-scoped actions route recorded in ARCHITECTURE
  §4 (`/api/definitions/{engineId}/{definitionId}/actions/{verb}`).
- **v3.3** — Variable editor designed (web-design + usability panel, DESIGN-REVIEW
  addendum): §4 Variables tab re-spec'd as a typed ledger (never raw-JSON-primary;
  Flowable Control anti-pattern banned); new §4a shared change-set editor — form-first
  typed widgets, type-lock, leaf-level json edits, json-only lazy source mode (CodeMirror 6,
  §10), one verification modal (generated sentence + structural path diff + exact-request
  expander + CAS freshness re-check), no-overwrite conflict recovery, offered-never-auto
  follow-on. IBM BPC form/source/verify/confirm precedent. Register R-UXQ-13.
- **v3.2** — Operator feedback round 4: dual-write rule (§6 — sync mutations inherit UNKNOWN;
  audit lifecycle PENDING→ok|failed|unknown; "dispatched — outcome verification failed",
  never a bare 500); break-glass normative semantics (§6 — what it bypasses and what it
  never does); group→scope mapping = hot-reloaded mounted file with ≤5 min grant SLA (§2);
  hierarchy breadth cap 50/node (§4); audit-integrity CI suite vs real Postgres
  (TEST-STRATEGY §11, R-TEST-10). Register R-SEM-18/19, R-SAFE-11/12, R-TEST-10.
- **v3.1** — §10: staged test-data pipeline made normative (S1 synthetic / S2 engine-
  generated on the compose profiles / S3 production read-only observation). New companion
  doc: TEST-SCENARIOS.md (scenario catalog `TS-*` + fixture catalog `FIX-*`, mapped to the
  SPEC §3 flag matrix and the register); TEST-STRATEGY gains §10 (generation rules) and
  points its §6 fixture catalog at TEST-SCENARIOS §1.
- **v3.0** — 14-seat review board (PO, BA, lead dev, architect, DevOps, test manager,
  embedded tester, UX expert, 2 usability testers, support team lead, support engineer, L3,
  L2 — see DESIGN-REVIEW round 3). New: §0 glossary + FAILING→RETRYING display rename;
  RESPONDER role, per-verb grants, protected instances, read-only engine mode, break-glass,
  session/access governance; quantified service levels + operating envelope; normative
  signature contract; omnibox semantics; Stage 0 acknowledge/leak-views/badged counts;
  explain-status evidence; §5.0 reversibility + plain-language labels + tier-0 friction
  floor; bulk job state machine + circuit-open pause + Verify-now; normative audit schema,
  fail-closed audit, retention/PII, correlationId, ticketId, shift report; §10a UX quality
  standards; §12 re-cut (flow surgery → v1.1, ranked v1.x); §13 KPIs + release gate. New
  companion docs: REQUIREMENTS-REGISTER.md (all accepted findings, ID'd + prioritized),
  TEST-STRATEGY.md, OPERATIONS.md.
- **v2.4** — §2: engine-side fencing bullet (embedded-engine target architecture), explicit
  full-base-URL registry guarantee, identity tradeoff elevated to "audit golden master"
  (UI note + onboarding); §10: 7.x compose profile additionally validates error-JSON shape
  for the triage exception parser; ARCH §6: proxy/ingress network-scoping caveats.
- **v2.3** — Do-no-harm hardening (operator feedback): Resilience4j circuit breakers +
  bulkheads per engine; 15–30s triage-aggregation cache; variable byte-size caps (Variables
  tab + sibling diff); unindexed variable-search warning; identity/attribution tradeoff made
  explicit in §2/§9 with optional `X-Forwarded-User`; tenant-scoped RBAC
  (role × engine × tenant); external telemetry URL templates; tab-aware deep links;
  hierarchy max-depth limit.
- **v2.2** — §10 tech stack decided (ADR-001: Java 21/Spring Boot 3.5 + React/TS confirmed;
  OpenAPI-generated contract; virtual threads; test/lint/packaging pins; agent-ergonomics
  guardrails; Flowable 7.x compose profile). ARCHITECTURE gains §6 (inspecting
  embedded-engine apps / flap).
- **v2.1** — Added §5.1 remediation playbooks (fix-once-apply-to-class, v2 headline) and
  §5.2 sibling diff (v1.x); release train updated accordingly.
- **v2.0** — Full refinement after IBM BAW + competitor research and the four-seat design
  review: status flags + FAILING tier + subprocess roll-up + corrected DLQ paging; three-stage
  IA with triage landing and full-page detail; omnibox; failure-time filtering; error-class
  grouping; verb catalog with preserved-semantics labels; guard ladder + reasons + typed
  target-specific tokens; server-side bulk jobs with honest outcome classes; audit surfaced +
  notes; event-subscription visibility; four job lanes; multi-tenancy; CMMN filtering;
  Postgres + dual auth; rejected-features register. See [DESIGN-REVIEW.md](DESIGN-REVIEW.md).
- **v1.0** — Initial agreed spec.
