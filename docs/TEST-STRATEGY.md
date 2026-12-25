# 🧪 TEST STRATEGY — Process Inspector

Governance layer over the tooling pinned in SPECIFICATION §10 and the `engine-harness` /
`unit-test-patterns` skills. Register IDs: R-TEST-01…09 (REQUIREMENTS-REGISTER.md).

## 1. Risk ranking → coverage floors (R-TEST-01)
Test depth follows product risk, not code size:

| Rank | Area | Floor |
|---|---|---|
| R1 | **Status join & derived flags** (a wrong status is the product lying) | ≥90% branch on rung-1 logic; every flag combination incl. collisions (suspended+DLQ, subprocess roll-up at depth limit, RETRYING parked in the timer table, CMMN filtering, tenant threading) proven against real engines on **all three compose profiles** |
| R2 | **Guard ladder / RBAC / tenant scoping** (the only permission layer) | 100% enumerated matrix: every mutating endpoint × role (VIEWER/RESPONDER/OPERATOR/ADMIN) × in/out-of-scope engine+tenant × read-only-engine mode → expected 403/greyed reason |
| R3 | **Bulk outcomes** | every outcome class (`ok/failed/skipped/skipped-protected/unknown/not_run`) produced by an automated test; timeout→UNKNOWN never re-fired; INTERRUPTED reconciliation |
| R4 | **UI flows** | Playwright smoke of FIND→ORIENT→DIAGNOSE→FIX→VERIFY, ≤10 min in PR CI; axe accessibility checks hard-fail |

**Backend line coverage and frontend coverage are CI gates** (issue #463). **Floor = measured
minus 3 percentage points, rounded down to a whole percent**, for every gated metric, so a
one-line miss does not flake the build (owner decision 2026-11-17):

| Gate | Measured (2026-11-17, unit scope) | Floor |
|---|---|---|
| Backend bundle, `mvn test` | 83.2% line / 68.8% branch | 80% line / 65% branch (`jacoco:check` in the `unit` job) |
| Backend packages (one rule each) | surgery 87.8, config 91.0, dto 90.5, attention 97.8, sibling 98.2, stream 94.1, bulk 86.1, incident 86.8, diag 100, audit 90.1, selfheal 94.0, ops 87.5, aggregate 91.4, client 85.7, triage 96.1, security.mapping 96.8 | line: 84, 88, 87, 94, 95, 91, 83, 83, 97, 87, 91, 84, 88, 82, 93, 93 (same order). Added 2026-12-25 (#938), measured that day, same rule: action 71.7, security 77.6, migration 87.8, registry 83.2, floors 68, 74, 84, 80; action and security are under the bundle floor and are gated anyway (write paths and login). The other packages under the bundle floor have no package rule |
| Frontend, `npm run test:coverage` | 62.5% line / 51.9% branch / 52.5% functions / 61.4% statements | 59% line / 48% branch / 49% functions / 58% statements. `queries.ts` lines 97 (measured 100), `EditorPanel.tsx` lines 72 (measured 75) |

**Ratchet.** When measured coverage has risen so that measured minus 3 (rounded down) exceeds
the floor, raise the floor to that value in the same or the next pull request. Never lower a
floor without an owner decision recorded in the pull request. The 80% backend / 70% frontend
figures above stay the risk-ranked aspiration; the frontend is not there yet. #464 lifted the four core classes (`SearchService` 95%, `ProcessApiClient`
100%, `TriageAggregationService` 96% line) with rung-2 WireMock tests that replay RECORDED
flowable-rest 6.8/7.1 documents (`backend/src/test/resources/wire/`, re-recorded by
`scripts/record-wire-fixtures.sh`); the live status join stays on the dockerized `*IT` rung. `jacoco.xml` and
`frontend/coverage/coverage-summary.json` are CI artifacts. `scripts/ci-dashboard-push.sh`
copies the two line totals into `status.json` as a sparkline (one point per green `ci` run
on main, and one per green nightly). The trend is visible after three of those samples.

Both reports are unit-scope. The dockerized `*IT` suite adds coverage that is not in these
numbers. `mvn test` runs `jacoco:check`; `npm test` does not (the frontend CI job runs
`npm run test:coverage`).

## 2. Milestone gates (R-TEST-02)
**Entry:** previous exit gate green; required fixtures exist. **Exit:** (a) full suite green on
all applicable profiles, 3 consecutive CI runs; (b) floors met for touched code; (c) zero open
Sev1/Sev2; (d) every "Done when" demo converted into an automated E2E that IS the gate.
M2a additionally: the six status-join bugs from DESIGN-REVIEW re-expressed as red-first
regressions.

## 3. Defect taxonomy (R-TEST-03) — severity derives from the design principles
- **Sev1 (release-blocking by definition):** any *quiet lie* — wrong status/flag rendered; a
  count shown without lower-bound labeling under truncation/engine error; guard-tier, RBAC,
  tenant-scope or protected-instance bypass; action executed against a different target than
  confirmed; mutation with missing/wrong audit row; timed-out mutation auto-retried.
- **Sev2:** labeled-but-wrong data; capability-gated feature hidden instead of
  greyed-with-reason; broken deep link/URL state.
- **Sev3/4:** conventional functional/cosmetic. Every Sev1 fix lands red-first.

## 4. Golden files: the signature normalizer (R-SEM-03)
Versioned corpus ≥30 real exception payloads **per engine major** (6.x, 7.x), captured from
live compose profiles by `docker/capture-error-corpus.py` (never hand-written; it deploys
the organically-failing error-zoo seeds and harvests message + stacktrace per job),
committed under `backend/src/test/resources/error-signatures/{6.x,7.x}/corpus.json`.
`ErrorSignatureGoldenCorpusTest` is the CI gate: zero unparseable entries, the exact
kind→root-class mapping, one-signature-per-kind grouping (the ID-stripping proof), and
cross-major hash convergence for tail-bearing 7.x messages. A normalizer change must bump
`algoVersion`, re-run the capture, and show the grouping diff in the PR. Image bumps
re-capture the corpus before capability sign-off.

Since algo v2 the corpus also carries the **#270 stability gate**
(`identityIsSnippetOnlyAndRefinementNeverRekeysAGroup`): for every entry, adopting a
stacktrace-refined class as display must leave the hash untouched. Its first half is
deliberately a *self-check* — it asserts the snippet and refined forms genuinely hash
differently (they do, on 60/60 captured entries), because if those ever converged the rest of
the gate would pass vacuously. That same assertion is the standing evidence for why #270's
originally-proposed fix was rejected: the normalized MESSAGES differ too, so dropping the
exception class from the hash would have closed none of the 60.

**Never hardcode an algo version in a fixture** — use `ErrorSignatureNormalizer.ALGO_VERSION`.
The v2 bump turned 18 ack/incident tests red at once, all with the same shape: a fixture
pinned to `1` made the stale-generation guard fire, so the test exercised the refusal path
instead of what it meant to test. Pinned literals fail loudly on the bump that follows them,
but a pinned *stub key* (`findBySignatureHashAndAlgoVersion("h", 1)`) fails quietly — it just
stops matching and the code under test sees an empty result.

**A separate, NON-gating corpus measures grouping *quality*, not the contract.** Issue #350
(R4) added `backend/src/test/resources/grouping-quality/corpus.json`
(`scripts/harvest-grouping-quality-corpus.py`, `GroupingQualityBaselineTest`) — a
hand-labeled-ground-truth corpus used to measure over-/under-grouping (Drain/dedupT
methodology) against the current normalizer. Do not confuse it with the golden corpus above:
the golden corpus gates `ErrorSignatureNormalizer` itself (zero-unparseable, exact
class-mapping, `#270` stability); the grouping-quality corpus never gates anything — it is a
one-shot baseline + regression pin, findings in `docs/reviews/R4-GROUPING-QUALITY-2026-08.md`.

## 5. Security testing (R-TEST-06)
Scope: path-whitelist bypass (traversal, double-encoding, method override), the full
RBAC×tenant×mode matrix incl. SSE and bulk endpoints, CSRF, ARCH §6 fencing probed **from
outside the trusted network path**, secret non-leakage in envelopes/audit, actuator surface,
CSV formula injection, hostile-exception-message fixture. Executed by an independent tester
during M6; zero high findings at GA. Continuous: SCA hard-fails known-exploitable or CVSS ≥7.

## 5a. ArchUnit structural guards (R-TEST-03, R-TEST-06 — issue #309)
Any CLAUDE.md sentence asserting universal rail coverage ("every mutating endpoint follows
ALL the corrective-actions rails", "the BFF whitelists engine paths") is backed by an
enumerable, CI-enforced test wherever the invariant is genuinely structurally expressible;
where it isn't, a documented manual-review checklist item substitutes (never a silent gap).
**Expressibility-gated**: a candidate is only landed as an ArchUnit rule if it needs no
hand-maintained roster/list to stay both correct and enforced; otherwise it is dropped in
favor of a checklist item, stated explicitly.

Landed (`backend/src/test/java/io/inspector/...`):
- `NoSleepInTestsArchTest` (`io.inspector`) — `Thread.sleep`/`TimeUnit.sleep` banned from
  every test class (§9's anti-flakiness doctrine).
- `security.reauth.DangerousActionReauthCoverageArchTest` (issue #295) — a **hand-maintained
  roster** (not structurally derivable: tier lives only on the `ActionVerb` enum, so a
  non-`ActionVerb` dangerous surface has no shared marker to key on) of classes that must call
  `DangerousActionReauthGate.enforce(auth)`. This is the deliberate, documented fallback #295
  chose over a fake structural check; #309 defers to it rather than building a second,
  competing mechanism.
- `api.MutatingEndpointRbacArchTest` (issue #309) — every method in `io.inspector.api..`
  mapped to `@PostMapping`/`@PutMapping`/`@DeleteMapping`/`@PatchMapping` must carry
  `@PreAuthorize` at method or controller-class level. ONE named exception:
  `SearchController.search` (a VIEWER-floor read gated by `ReadScopeGate`, not an RBAC tier —
  `@PostMapping` only because the filter travels as a request body).
- `client.RestClientWhitelistArchTest` (issue #309) — no class outside `io.inspector.client..`
  depends on `RestClient` directly (the F1 URI-concat whitelist-bypass class,
  docs/IMPROVEMENT-PLAN-2026-07.md). ONE named exception: `AlertWebhookSender`
  (`io.inspector.security.mapping`) builds its own `RestClient` to fire break-glass/
  access-change webhook alerts — it never talks to a registered Flowable engine, so routing
  it through `GuardedCaller` doesn't apply.
- `NoSynchronizedInMainSourceTest` (issue #327, follow-up to #309/#306) — NOT an ArchUnit
  rule (#309 originally spiked and dropped this candidate — see below for why). A plain
  source-text scan asserting zero `synchronized` keyword occurrences (method OR block, outside
  comments) anywhere under `src/main/java/io/inspector`. #327 eliminated the last four
  `synchronized (lock) { … }` sites (`EngineRegistryStore`, `AccessMappingAdminService`,
  `ScopeMappingService`, `BreakGlassAuditSink`, all swapped to `ReentrantLock`), which changed
  the expressibility calculus versus #309's spike: with ZERO legitimate `synchronized` usage of
  any kind left, the fuzzy "is this particular synchronized around blocking I/O" question that
  blocked an ArchUnit rule is moot — no hand-maintained type list, no method-vs-block
  distinction needed, just "is the keyword present at all". Still can't be an ArchUnit rule
  (its bytecode-level API has no block/statement visibility, per #309's finding below), so this
  is a textual guard instead — same ban, different mechanism.

Both new #309 rules were proven to actually catch drift (not just vacuously pass) before
landing: each was run once against a deliberately broken copy of the tree (a stripped
`@PreAuthorize`; a scratch class depending on `RestClient` outside the client package) and
confirmed red, then the tree was restored and confirmed green. `NoSynchronizedInMainSourceTest`
(#327) was proven the same way: run once against a scratch `synchronized (this) { … }` block
reintroduced into `ScopeMappingService`, confirmed red, then reverted and confirmed green.

Spiked and **dropped** (too fuzzy to express without a hand-maintained list or beyond
ArchUnit's structural surface) — manual-review checklist items instead, in the
`corrective-actions` skill:
- Every read fan-out over `EngineRegistry.all()` consults `ReadScopeGate` (R-SAFE-17) — three
  incompatible call shapes coexist (parameter-threaded, cross-class post-hoc projector,
  genuinely-unscoped infra/self-lookup) with no structural signal that discriminates a real
  gap from a false positive.
- No `synchronized` around blocking I/O AS AN ARCHUNIT RULE (CLAUDE.md's Java-21-VT rule,
  issue #306) — ArchUnit's `JavaModifier.SYNCHRONIZED` only sees `synchronized` METHODS; every
  real instance in this codebase was a `synchronized (lock) { … }` BLOCK, which ArchUnit's API
  has no visibility into. At the time of the #309 spike, "blocking I/O" also had no closed
  structural definition short of a hand-maintained type list (some `synchronized` usage might
  have been legitimately non-blocking). The spike surfaced the pattern still live in
  `EngineRegistryStore`/`AccessMappingAdminService`/`ScopeMappingService`/`BreakGlassAuditSink`
  (predating #306, which only fixed `AuditService`) — tracked as issue #327, and NOW LANDED as
  `NoSynchronizedInMainSourceTest` above (a source-text scan, not ArchUnit — #327 made the
  broader ban expressible once zero legitimate `synchronized` usage remained; the ArchUnit
  block-visibility gap itself is unchanged and would still block an ArchUnit-native version of
  this rule).

## 6. Fixture catalog (R-TEST-04)
Every seed process / captured payload has a stable ID (`FIX-STATUS-03: suspended+DLQ
collision`), an owner (lead dev), and a purpose. The SPEC §3 flag matrix maps to fixtures —
an empty cell is a visible coverage gap. Mandatory cells: each flag alone, each collision,
roll-up at depth 1/limit/limit+1, RETRYING in job+timer tables, CMMN rows (both *filtered from
every join leg* and *counted* as `outOfScopeDeadletters` per R-SEM-20 — `OutOfScopeDeadlettersTest`
at rung 1, `TriageCmmnScopeIT` on 6.8, `TriageCmmnScopeLegacyIT` for the 6.3 null gate), tenant
threading.
Capture scripts live in `docker/`; captured fixtures carry the engine image tag.
The catalog is realized in [TEST-SCENARIOS.md](TEST-SCENARIOS.md) §1 (fixtures `FIX-*`) with
the scenario mapping (`TS-*`) in its §§2–12.

Definition heat (#786, DEFINITION-HEATMAP.md §8) is proven at rung 4 by `HeatIT` (6.8 + 7.1, the
`migration-findings` stack), `HeatLegacyIT` (6.3.1, a `legacy` leg) and `Heat68IT` (nightly
`engine-its`), all on `HeatITBase`. They seed `heatProbe` (`docker/processes/heat-probe.bpmn20.xml`:
14 runs to one named end, 8 to the other, 1 detour with two extra history rows; a 3 s timer; an
event-based gateway whose message is sent over REST while its one-year timer stays armed) and
`heatProbeInstanceLevel` (per-process `flowable:historyLevel` `instance`), and lower the bounds in
the test registry: page size = one normal instance's rows (13; 7 on 6.3), so the detour is dropped
as `tooManyRows`; `inspector.heat.sample-size` 20, `max-sample-size` 25. They assert hit counts,
rates and funnel against the seed, the timing order, "newest N of M", the AGGREGATE lane and the
cache through `engine_fanout_duration_seconds{leg="AGGREGATE"}`, and the refresh throttle.

## 7. Performance scenarios (R-TEST-05, replaces "Load-test fan-out")
| # | Scenario | Threshold | When | Status |
|---|---|---|---|---|
| P1 | 10 stub engines, 3 slow (read-ms−500), 2 timing out | search P95 ≤ read-ms+2s; correct envelope; BFF health P99 <200ms throughout | M2 exit, re-run M6, nightly | ✅ `FanoutPartialFailureIT` (nightly job `fanout-partial-failure-p1`, issue #298) |
| P2 | 50k-row DLQ vs `dlq-scan-cap` | scan ≤10s, `truncated@cap`, un-scanned never shown healthy | M2 exit, nightly | ✅ `DlqScanCapVolumeIT` (nightly job `dlq-scan-cap-p2`, issue #299) |
| P3 | 50 SSE clients held 20 min while 600-item bulks run back to back (2 stub engines) | see the P3 thresholds below | nightly | ✅ `SseBulkSoakIT` (nightly job `soak-p3`, 30-min budget, issue #467); `soak-p3` green on the scheduled nightlies of 2026-11-14/15/16/17 (runs 43546065067, 43667688011, 43792260642, 44002902846; 21m47s, 21m47s, 21m51s, 21m18s against the 30-min budget); §C-8 closed |
| P4 | 100 landing loads in 5s | one engine-query round per aggregation (≥99% cache hits); Refresh rate-limit holds | M3 exit | ✅ `perf-scenario-p1.js` (nightly job `perf-p1`, §C-10) |

**P3 thresholds** (`SseBulkSoakIT`, issue #467). The hold is a parameter, `-Dsoak.minutes=<n>`
(default 3); the nightly runs 20. 50 `viewer` streams on `/api/bulk/events` stay open for the
whole hold while select-all-matching-filter `suspend` bulks of 600 items (300 synthetic
dead-letter rows on each of two `StubFlowableEngine`s) run one after another, with a real
Testcontainers Postgres under the bulk and audit rows. Every number is read from
`/actuator/prometheus`, the surface the alert rules evaluate:

- **Per-item reporting complete:** every job ends `COMPLETED`, `totalItems` = 600, every item
  is `ok` with `finishedAt` and `auditId`, and the stubs acknowledged exactly 600 writes per job.
- **Zero dropped or duplicated events:** every subscriber saw a `bulk-job` event for every job,
  and all 50 saw the same number of events per job. The hub sends each coalesced flush to every
  live emitter, so any difference between subscribers is a drop or a duplicate.
- **Emitters:** `sse_emitters_active` stays at baseline + 50 after every job, and is back at
  baseline within 60 s of the clients disconnecting (the 15 s heartbeat is what notices them).
  That teardown adds 0 to `sse_emitter_errors_total` and at most 50 to
  `sse_emitter_disconnects_total`, one per closed stream (#624).
- **No `SseEmitterErrorsSpiking` condition during the hold:** at most 5 increments of
  `sse_emitter_errors_total` in any 5-minute window, and no `sse_subscriptions_refused_total`.
  Each subscriber also receives at least `hold/15s − 2` heartbeats.
- **Heap:** post-GC `jvm_memory_used_bytes{area="heap"}` at the end of the hold is at most 10%
  above the baseline taken after the second (warm-up) job. The test calls `System.gc()` before
  each sample; it shares the JVM with the BFF, so a post-GC figure is the leak signal.

The BFF, the stubs and the SSE clients share one JVM. The job therefore needs no slot port block
and no route from a container back to the runner (hp02's rootless-DinD slots have none). Its only
docker use is the Testcontainers Postgres, reached from the runner like `container-its`.
Measured locally on 2026-11-12 (hp04, `-Dsoak.minutes=5`): 307 s held, 38 jobs × 600 items,
each job settled in about 7.5 s (20 ms stagger, 4 permits per engine). Each subscriber saw 26–27
`bulk-job` events per job, with no difference between subscribers. Post-GC heap was 85 MiB at
baseline and 86 MiB at the end (+1.0%). There were 0 emitter errors during the hold. Since #624 a
client closing its stream counts once in `sse_emitter_disconnects_total` and never in
`sse_emitter_errors_total`: a 1-minute run on 2026-11-13 closed 50 streams at teardown and
recorded 50 disconnects and 0 errors, and the suite asserts no error increase and at most one
disconnect per stream at teardown. Building this suite also showed
that `inspector.bulk.*` was not binding at all (#623, fixed alongside).

## 8. Capability matrix (R-TEST — SHOULD)
Per capability flag × profile: probe detects expected value; supported → verb succeeds E2E;
unsupported → BFF rejects with the capability reason AND UI greys with matching tooltip.
"No orphan flags": CI fails when a flag lacks matrix rows. PR CI runs the current-6.x
column; nightly runs the full cross.

Verified 2026-10-23 with `EngineHealth7IT` (capability flags) plus `Search7IT`,
`Triage7IT`, `ExternalWorkerJob7IT`, and `Kway7IT` against `flowable/flowable-rest`.
`GET /management/engine` returns `name`, `resourceUrl`, `exception`, and `version` on both.
8.0.0 does not start with `7.`; cliffs stay numeric major/minor compares.

| profile | image | `version` | changeState | migration | externalWorkerJobs | scopeType | activityHistory |
|---|---|---|---|---|---|---|---|
| flowable-72 | `flowable/flowable-rest:7.2.0` | 7.2.0 | true | true | true | true | true |
| flowable-80 | `flowable/flowable-rest:8.0.0` | 8.0.0 | true | true | true | true | true |

## 9. Testability hooks (R-TEST-07 — normative)
- One `java.time.Clock` bean behind every age/staleness/cache computation; **event timestamps
  always from engine responses**, never BFF receive time; ages floored at 0.
- Curated-view thresholds are config (test profile: seconds, not days).
- RETRYING pinned deterministically: seed task carries the
  `<flowable:failedJobRetryTimeCycle>R10/PT1H</flowable:failedJobRetryTimeCycle>` extension
  ELEMENT (the attribute form parses but is silently ignored — proven on flowable-rest 6.8;
  `validate-bpmn` skill §2); fast-DLQ seeding: `R1/PT1S`, same element form.
- **Anti-flakiness doctrine (enforced, not advisory):** `Thread.sleep()` in any test is a
  hard failure — an **ArchUnit rule in the unit suite** bans `Thread.sleep`/`TimeUnit.sleep`
  from test classes, so a PR containing a fixed sleep fails CI before review. All
  time-dependent assertions use Awaitility with explicit bounds
  (`atMost` sized to the awaited state, explicit `pollInterval`), and `untilAsserted`
  evaluates **real state** — the flowable-rest endpoint or the BFF's own API, never a mock
  interaction or local variable. Awaitility never wraps a mutation (poll reads only).
  Canonical idiom + sizing table: `engine-harness` skill.
- Truncation tested with test-registry `dlq-scan-cap: 50`, `max-page-size: 10` (never by
  seeding 10k jobs).
- **Transient self-heal fixture (issue #359, RETRYING-RISK-LANE.md §7.2/G12):** the ONE seed
  process that fails organically then SUCCEEDS — `docker/processes/demo-self-healing.bpmn20.xml`
  (FIX-SELFHEAL-01/02, TEST-SCENARIOS §1.1b) — is clock-driven (a non-interrupting boundary
  timer, not a counter, since a variable set inside a failing attempt rolls back with it) and
  opt-in only (`PI_SEED_SELF_HEALING=1`), never part of `seed.sh`'s default path (would shift
  the fleet the R2/R4 baselines were measured against).   The ITs (`SelfHealLikelyLaneIT`/
  `SelfHealMixedLaneIT`/`SelfHealDwellSuppressionIT`, nightly `engine-its`) drive healing/escalation directly over
  REST instead — Awaitility-bound on real observed engine state, never racing the boundary
  timer's nominal duration — and additionally shrink `inspector.snapshot.bucket-width` (default
  60 s) per-test: the occurrence store upserts one row per `(incident, wall-clock bucket)`, so
  distinguishable spell samples need real bucket separation between `sampler.sampleOnce()`
  calls, which a short bucket plus an explicit Awaitility wait for the next bucket boundary
  (`SelfHealSeed#awaitNextBucket`) makes cheap and deterministic instead of racing wall time.
  **A retry cascade is a wall-clock budget, and a nominal cycle badly understates it:** measured
  on flowable-6 (2026-08-04) the async executor's timer-job acquire poll adds ~9-10 s to EVERY
  retry, so `R3/PT1S` is ~20 s of real retrying, not ~3 s. A spell that must SELF-HEAL has to
  still be retrying when the test heals it (that budget must outlast a whole bucket wait *plus*
  a `sampleOnce()` fleet scan, whose cost grows with the fleet), while a spell that must
  ESCALATE has to genuinely exhaust inside an Awaitility bound — opposite directions, so
  `SelfHealSeed` deploys the template TWICE per run, a HEAL copy (`R30/PT5S`) and an ESCALATE
  copy (`R2/PT40S`, few retries/wide interval). One shared cascade made the mixed-lane IT
  order-dependent: it passed alone and failed after a longer IT had grown the fleet, because
  the heal landed after the job had already dead-lettered — and a dead-letter job never retries
  on its own, so no longer Awaitility bound could ever have rescued it.
- Hierarchy depth via one self-recursive seed process (`depth < maxDepth` in-parameter);
  **cycle-guard is the documented exception to the never-mock-Flowable rule** (real engines
  cannot produce cycles) — tested at rung 1 over a fixture parent-map.
- Guard ladder E2E: register the same docker engine twice (`dev` + `prod`); drift fixtures
  via out-of-band engine mutation from Playwright; assert Enter-never-submits.
- **Playwright harness (landed with v1.1 flow surgery, the first R4 rung; CI-gated 2026-07-12,
  #85 — the second R4 rung, "axe accessibility checks hard-fail"):**
  `frontend/playwright.config.ts` + `frontend/e2e/`, `npm run e2e` (the `e2e` CI job on every
  PR/push). Smokes are HERMETIC — a `page.route` predicate on `/api/` fulfills every BFF call
  from canned DTOs (a URL predicate, never the `**/api/**` glob, which would hijack Vite's
  `/src/api/*` modules), so no BFF or engine is needed, only the Vite dev server. Mock-BFF
  smokes assert UI *invariants* (the flow-surgery specs record every `…/execute`/`…/restart`
  request and assert none fired — simulation-first is a tested property, not a convention);
  flows that need REAL engine semantics (drift fixtures above) stay on the live-stack rung.
  **`@playwright/test` is EXACT-pinned** (no caret) to the chromium baked into the CI runner image
  (`ARG PLAYWRIGHT_VERSION` in `docker/ci-runner/Dockerfile`). It moves only together with that ARG
  and a runner image rebuild on EVERY runner host (#707); a lone bump fails every e2e test with
  "Executable doesn't exist". Dependabot ignores it (`.github/dependabot.yml`).
  The never-mock-Flowable rule governs BFF join logic, not browser-side smokes of
  already-tested BFF contracts. Every spec calls the shared `scanA11y()` helper (`e2e/a11y.ts`,
  wraps `@axe-core/playwright`) at each settled UI state it already asserts against —
  `scripts/check-e2e-a11y-coverage.mjs` hard-fails the build if a spec never calls it, closing
  the gap an autouse fixture would leave (autouse would also risk scanning mid-transition DOM
  and false-positive). The same script counts ROUTES, not only files (#921): every `path:` in
  `src/main.tsx` needs a `{ path, sample }` line in `src/routing/routeTable.ts`, and
  `e2e/route-smoke.spec.ts` opens every line in the light and the dark theme against a stubbed
  BFF (`e2e/route-smoke-stubs.json` holds a body only where `[]` breaks a page), checks that the
  page is inside the shell with no Not Found page and no error panel, and runs the axe scan. A
  new route without a table line fails the build with its path. A `knownViolation` on a table
  line is a tracked axe gap: the smoke expects the scan to fail there (the line must go with the
  fix) and the script prints every such line on each run. Chromium is baked into the CI runner image
  (`docker/ci-runner/Dockerfile`), not installed per-job — the runner is ephemeral and only
  `/opt/hostedtoolcache` survives a restart.
  - **Host netlink isolation (#698).** The slots run with `network_mode: host`, so every docker
    bridge/veth any job or project creates on that host is an address change to Chromium's
    `AddressTrackerLinux`, and Chromium aborts in-flight requests with `net::ERR_NETWORK_CHANGED`.
    A Vite dev-server page load is ~60 module requests, so one abort leaves the page blank and
    the spec times out on a locator — not CPU load. Evidence (2026-11-12..16): 179 of 180
    failed-attempt traces in the `playwright-report` artifacts carry the error (three more
    artifacts, left out, were a missing-browser install); 20 hard-red `e2e` jobs, 19 on hp04,
    two of them with no other job of this repo on the host; workers are already 1 per slot.
    `ci/contract.sh`'s `e2e_no_netlink` helper builds `frontend/e2e/no-netlink.c` (an
    `LD_PRELOAD` shim that refuses `NETLINK_ROUTE` sockets, so Chromium assumes always-online);
    the `e2e` part and the nightly `e2e-real` part both call it (#702: e2e-real brings its own
    compose engines up on the host network — the same churn), and `playwright.config.ts` and
    `e2e-real/playwright.config.ts` preload it into the browser processes only;
    `scripts/e2e-netlink-selftest.sh` pins all of it (run by the `lint` part and the helper).
    e2e-real's `open()` reload (#705) stays as the second line of defence. Reproduction of the
    e2e-real suite on hp04 with its own compose project plus a docker network + container every
    ~15 s: before — 3 aborts logged over 3 runs (each rescued by `open()`; nightly run
    43975585816 hit 5 and went red); after — 0 `ERR_NETWORK_CHANGED` lines over 3 runs.
    Hermetic-suite reproduction (#698) on hp04, 4 copies in parallel on the slot ports plus a docker network +
    container every ~15 s (~2,300 netlink events): before — 30 flaky / 380, every failed
    trace `ERR_NETWORK_CHANGED`, wall 457–539 s; after — 0 flaky / 380, wall 407–424 s.
    `retries: 1` stays, and it is not what makes the run green.
- Breakers: per-engine test profile (window 2, open 500ms) + WireMock fault/scenario recipes;
  assert cache hits don't count against the breaker.
- Bulk cancel/UNKNOWN: latch-gated WireMock stub engine (dispatch order made total via
  concurrency 1); `write-ms` governs mutation timeouts.
- OpenAPI gate determinism: maven-plugin export, sorted keys, fixed info.version, exact
  version pins. SSE contract asserted against the documented event catalog (not OpenAPI).

## 10. Test-data generation — three stages (normative; R-TEST-04/07)
Test data moves toward reality as the confidence claim grows. Each stage has hard rules;
mixing stages silently is a doc/test bug. Scenario catalog:
[TEST-SCENARIOS.md](TEST-SCENARIOS.md) (stages tagged per scenario).

**S1 — Synthetic (ladder rungs 1–3 only).** Hand-built fixture objects via builders (never
raw JSON blobs) for pure join/merge/filter logic; WireMock/MockWebServer payloads for
client-fault shapes only — timeouts, 5xx, breaker cycling, truncated pages, hostile
messages, and scale that must never be seeded for real (the 50k-DLQ P2 stub). Synthetic
wire payloads are **forbidden for join/status/paging semantics** (the never-mock-Flowable
iron rule); the two sanctioned exceptions are the hierarchy cycle-guard (real engines
cannot produce cycles) and CMMN-row filtering where a profile lacks CMMN REST. Determinism:
seeded builders, the `Clock` bean, no wall-clock reads. Replaying a **captured** corpus
(§4) in CI is S1 execution of S2-provenance data — capture provenance is what makes it
legitimate.

**S2 — Generated real data on the dockerized engines (rung 4 + E2E).** All engine
semantics are proven against data *generated* on real `flowable-rest` containers, strictly
over REST (deploy → start → mutate), by idempotent seed scripts in `docker/` plus per-test
setup classes — never by hand-crafted DB rows or mocked responses. Every status/collision
is manufactured per the recipes in TEST-SCENARIOS §1.2 (fast-DLQ `R1/PT1S`, pinned RETRYING
`R10/PT1H`, suspend-after-dead-letter, recursive depth seeding), with poll-with-deadline
and engine timestamps only (§9). Runs on **all three compose profiles**. Captured corpora
(error signatures, capability snapshots, 7.x error JSON) are S2 outputs committed with the
engine image tag and re-captured on every image bump. The R-NFR-02 reference dataset is
S2-generated nightly, bounded by the operating envelope (≤5k DLQ); anything larger is
S1-stubbed, never seeded.
**Raw SQL/JDBC insertion into engine tables is REJECTED as a seeding mechanism** — Flowable
job/execution rows carry invariants (execution linkage, revision counters, exception byte
arrays) that hand-built rows can violate, encoding states no real engine produces: the
quiet-lie class applied to test data. Speed comes from `R1/PT1S` retry cycles and parallel
REST seeding; *scale* comes from lowering the caps under test (`dlq-scan-cap: 50`) or
S1 stubs — never from bypassing the engine. The seconds-fast feedback loop is preserved by
construction, not by a backdoor.

**S3 — Production, read-only observation.** Production engines are validation targets,
**never data generators**: registered `mode: read-only` (R-GOV-04) under a dedicated
read-only credential; no seeding, no mutation, no load generation; scan caps enforced.
Checks (TEST-SCENARIOS §12): shadow status validation via "explain this status" evidence
(mismatch = Sev1 by taxonomy §3), signature-normalizer coverage over the real DLQ,
operating-envelope and latency observation, capability-probe and clock-skew verification.
Prod payloads enter the repo only through the sanitized golden-corpus pipeline
(secret/PII scrub + named approval, R-AUD-03). S3 is observational — it files defects,
never gates CI.

## 11. Audit-integrity suite (R-TEST-10 — merge-gating, S2 + Testcontainers)
The fail-closed audit rule and the dual-write UNKNOWN rule (SPEC §6/§9, R-AUD-01,
R-SEM-18) are the system's integrity spine and get their own named CI suite, run against
**real PostgreSQL** (Testcontainers) — stateful DB failure modes are exactly what H2 or
mocks hide:
- **Fail-closed proof:** Postgres stopped/unreachable → a tier-1 mutation is REFUSED before
  any engine call (assert via WireMock: zero requests received); error names Postgres.
- **Dual-write proof:** audit `PENDING` written → engine call succeeds (WireMock) →
  Postgres killed before the outcome UPDATE → response is "dispatched — outcome
  verification failed" (never a bare 500), row remains/recovers to `unknown`, Verify-now
  reclassifies it.
- **Pool exhaustion:** Hikari pool saturated (hold all connections in-test) → mutations
  queue/fail-closed per config, reads degrade gracefully, `audit_insert_failures_total`
  increments.
- **Transaction rollback:** a failed audit transaction never half-commits (row count
  invariant before/after).
- **Reconciler sweep:** stale `PENDING` rows older than `write-ms`+grace are swept to
  `unknown` on startup.
These scenarios are S1/S2 hybrids (WireMock engine + real Postgres) and merge-gating from
M4 (OPERATIONS §8 gate 3 is this suite).

## 12a. Requirement → suite traceability (R-TEST-02/04)
Coverage floors and the fixture catalog are only credible if every requirement resolves to a
real suite. [TRACEABILITY-MATRIX.md](TRACEABILITY-MATRIX.md) is that ledger: `R-*` → `TS-*` →
concrete `*Test`/`*IT`/`*.test.ts`/`*.spec.ts`, with an honest coverage-gap register (its §C).
Two suites make the register's "no orphan endpoint/verb" rule mechanical rather than aspirational:
- **`RbacGuardMatrixTest`** (L1) — the *generated* verb×role RBAC matrix (TS-RBAC-01, the R2
  floor): it iterates `ActionVerb.values()`, so a verb shipped without a role floor fails CI.
- **`catalog.test.ts` TS-VERB-14 block** (vitest) — iterates `VERBS`; a verb without a
  reversibility badge or its §5.0 plain label fails CI.
The two current release-gating (P1) open gaps are matrix §C-5 (audit-integrity pool/sweep/REVOKE
beyond `FailClosedAuditIT`) and §C-16 (the single canonical-arc E2E behind the per-surface smokes).

## 12. UAT & soak (R-TEST-08/09)
**Real-stack e2e smoke (nightly `e2e-real`, issue #466).** Every `frontend/e2e/` spec is
hermetic (`page.route`), so before #466 nothing automated drove UI → BFF → engine. The
`frontend/e2e-real/` project (own config, `npm run e2e:real`, NO `page.route`) closes that:
the nightly job boots `docker/docker-compose.dev.yml` (flowable-6 + postgres) on the slot's
port block (`scripts/free-port.sh`), runs `smoke-test.sh` + `seed.sh`, starts the BFF jar, and
Playwright starts Vite against it. `global-setup.ts` starts the suite's OWN fixtures over engine
REST (never `ACT_*` rows) under a run-unique business-key prefix — one `demoFailingPayment`
dead-letter, 25 `demoUserTask` instances split over both engines, one FIX-ACME-06
(`acmeApiOutage`) dead-letter per engine — and every mutating arc filters on that prefix, so
nothing else on the stack is touched. Arcs (GOAL-CATALOG): engines health strip + registry +
system page (read-only — "Test connection" moves an engine's lifecycle to `probed`, so the
smoke never presses it); TS-E2E-01 triage → error class → inspect → fix variable → retry →
COMPLETED → audit; deep paging to the engines' total; reason-gated bulk Suspend read back via
search; and a console guard (`05-no-render-warnings`, #610) that the real sign-in flip raises no React cross-component update warning — also guarded per-PR by the vitest `Shell.signinFlip.test.tsx` (real `useMe`, 401→200), since e2e-real is nightly-only. Dev ladder users only (password `dev`), signed in through the real form. axe scans at
every settled state (`check-e2e-a11y-coverage.mjs` covers both directories). Serial, no
retries (a re-run of a mutating arc would act on changed state); waits are Playwright
auto-waits and bounded `expect.poll`/`toPass` against real state. Failures upload the HTML
report, traces and the BFF log. Not merge-blocking, like the rest of nightly.

UAT at M6: ≥3 practicing support engineers, scripted incident scenarios from the fixture
catalog, ≥80% unassisted completion; trust-breaking observations file as Sev1/Sev2. Weekly
post-M6 soak: 4h mixed load with engine kills + BFF restart mid-bulk; assert breaker cycling,
INTERRUPTED with intact partial report, no UNKNOWN auto-retry. Playbook test charter is a
precondition for starting v2 playbook work.
