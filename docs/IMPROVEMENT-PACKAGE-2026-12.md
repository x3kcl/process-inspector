# Improvement package — 2026-12-25

**Provenance.** Review at main `0640050c` (v0.12.0 + 3 commits). Method: ten independent
review agents — three market lenses (Flowable ecosystem since the 2026-10 Hub review, other
workflow consoles, cross-cutting 2026 trends), four inside lenses (GitHub backlog, backend,
frontend, adoption/operations/docs) and three naive usability testers (`viewer`, `responder`,
`operator`) who drove the public demo at https://pi.naumann.cloud in a real browser at
1440x900 and 390x844. An expert panel (product, operator, UX, engineer, skeptic) then reviewed this document; §8 logs what changed. This document is the
WHEN for the review's output; slices fold WHAT/HOW changes into SPECIFICATION/ARCHITECTURE
(spec-sync).

## 1. Verdict

The incident core is very good: triage by error class, instance detail, guarded bulk, audit,
handover. Testers could orient on a failed instance in under 10 seconds and reach stacktrace,
variables and prior actions in two clicks. No authorization hole was found in the backend.
On features the Inspector is at or ahead of Flowable Hub 2027.1 EA1 and Camunda 8.10 Operate
in its segment.

Four things keep the whole product below "very good":

1. **The October Hub-parity surfaces are unfinished in the UI.** Jobs explorer, task browser,
   definitions, deployments, housekeeping and system info shipped as bare tables that skip the
   house components, URL state, tests and, in one case, a safety rail. The operator tester
   could not complete 3 of 8 day-2 tasks.
2. **State never leaves the UI.** No notification when an incident opens or regresses, no
   fleet or incident metric for an alert rule.
3. **Nobody outside can adopt it.** No production install path, no Kubernetes artefact
   (accepted for now: Helm is demand-gated, D3), no
   changelog, no docs site, an empty GitHub repo page (1 star), and a release quick-start
   command that fails as published. The audit trail shows no operator action since
   2026-08-05, so the demand trigger for #106 (playbooks, open, parked 2026-11-17) cannot
   fire; #492 (MCP) was closed as not planned on 2026-11-18, a parking decision. Flowatch
   (v1.0 since 2026-06, 4 stars) describes itself as "the browser GUI for Flowable 7+ OSS";
   it is single-engine and the browser holds the engine credentials.
4. **The OSS engine is moving under us.** Flowable main (the future 8.1; newest release is
   still 8.0.0) changes REST defaults the Inspector depends on; 8.0 ships a migration
   validator the SPEC says does not exist; 8.0.0 carries unpatched REST advisories that no
   console tells OSS operators about.

## 2. Package shape

Three releases and a candidate list. One product epic in flight at a time; repo-page, docs,
CI-only and test-only slices (E0, most of E4, P-91, P-92, P-98b, P-98c) may run beside it because they
share no product code. Every behaviour change is test-first; every mutating slice follows the
`corrective-actions` rails; docs move in lockstep.

**One slice = one PR = one RED commit** (LR-1/LR-2 freeze RED files at the PR head). A row
that says "n PRs" is an epic line and lands as n slices.

| Release | Theme | Content |
|---|---|---|
| v0.12.1 (now) | Patch and repo page | E0, P-50 to P-52, P-91 |
| v0.13 | Trust, finish, installable | E1, E2, E3 on-call part (P-40, P-46, P-47), E4 (P-53, P-54, P-56, P-60 to P-62), E7 (P-02b, P-90a, P-90b, P-92, P-93a, P-97a, P-98b, P-98c, P-100) |
| v0.14 | Outbound and 8.x | E3 shell part, E5, E6 (P-80b and P-80c wait for Flowable 8.1), E4 rest (P-55, P-59), E7 rest (P-93b, P-95, P-96, P-97b) |
| v0.15 candidates | Demand-gated | E8 and the parked slices; nothing starts before the D5 signal (D6) |

Effort: S = under a day, M = one to three days, L = more than three days, for one agent
session with review.

## 3. Epics and slices

### E0 — Patch release v0.12.1 (now)

Also in this release: P-50 to P-52 (E4) and P-91 (E7). None touches product code.

| ID | Slice | Effort |
|---|---|---|
| P-01 | `OidcKeycloakIT` Keycloak start timeout (`withStartupTimeout` 3 min, image off 25.0 to a current 26.x, tag moved where Dependabot reads it); refresh #826 with the real cause (the 12-25 run failed on container-its) | S |
| P-02a | Land Dependabot #824 (one lint fix); close #822 and #814 (non-LTS base images) with ignore rules; Dependabot coverage of the composite action | S |
| P-03 | Fix the release-notes quick-start command (`INSPECTOR_DEV_PASSWORD` missing) in the release body, which lives in `release.yml`; `release.yml` runs `docker compose config` on every command line of the body before the "GitHub Release" step, so hand-pushed prerelease tags are covered too | S |
| P-04 | **Skipped 2026-12-26: the next release is v0.13.0.** Cut v0.12.1 from main (precondition: green `ci` run on main HEAD; a green nightly is a chosen gate, not a workflow one). Published v0.12.0 images carry advisories that main fixes. RUNBOOK rule: a fix for a HIGH in an image of the latest minor triggers a patch release | S |

### E1 — Safety and trust defects found on the live demo (v0.13, first)

P-11, P-12 and P-13a share one outcome surface at the button: an `ActionOutcome` line built in
P-11 (failure) and extended by P-12 (success) and P-13a (follow-up). For tier-0 inline verbs it
replaces the toast; modal verbs keep their own banner. No second banner variant.

| ID | Slice | Evidence | Effort |
|---|---|---|---|
| P-10 | Housekeeping must not prefill the typed-count confirmation for irreversible history delete; the hand-rolled `HousekeepingPage` form is replaced by the `DestructiveBulkWizard`/`GuardFields` flow, not patched beside it; clear the preview on filter change and enable Delete only on a fresh preview | frontend lens | M |
| P-11 | A failed action request shows nothing (uncaught `TypeError` on a missing response body). One error path in `dispatchInstanceAction`: the shared outcome line with `role=alert`, outcome worded "unknown", never "not sent" | responder, operator | S |
| P-12 | Make the tier-0 outcome visible; the guard stays. Retry job and Suspend/Activate are tier 0 (R-SAFE-03, SPEC §5.0/§6). Suspend/Activate is single-click in every environment; only side-effect verbs (retry-now, trigger-timer) get the two-step `InlineConfirm`, and only on prod. An 8 s outcome toast exists and all demo engines are DEV. First reproduce why testers saw no toast (missed, or broken by P-11). Then: persistent outcome line (delta + audit link), label "Retry now", one engine tagged `prod` on the demo and on the dev stack | all three testers | S |
| P-12b | Only if **D1** = yes: two-step `InlineConfirm` for Retry job in every environment, naming engine, instance, activity; R-SAFE-03, SPEC §5.0/§6 and TS-GUARD-01 amended in the same slice | D1 | S |
| P-13a | Retry follow-up on the instance: "Retry sent 10:45:37 — job failed again 10:45:48" or "step completed". Read at render time from a later poll, not from the call; the audit row is not rewritten | responder | S |
| P-13b | Shift report lists re-failed retries under NEEDS VERIFICATION | responder | S |
| P-14 | "Explain this status" renders inside the grid row, clipped to 48 px, headed UNKNOWN. UNKNOWN is `ModalShell`'s environment badge, not the status: pass the environment (or omit the badge for read-only dialogs) and portal inside `ModalShell`, for every modal opened from a grid cell | viewer, responder | S |
| P-15 | Every zero-result search shows the "retired fingerprint generation" message. Cause: the BFF sends `signatureGeneration: null` and `zeroState` tests `!== undefined`. Fix both sides; no new empty-state variant | responder | S |
| P-16 | The class-wide retry promised on the home error card is blocked by the link's own filter (FAILED+RETRYING scope refused) | operator | S |
| P-17 | Catch-all route and root `errorElement`: an unknown URL shows the raw router error | all | S |
| P-18 | `/admin/housekeeping` shows the full delete form to a viewer. Extract one "Requires X — you are Y" component from the inline strings; use it there and next to the disabled "Migrate instances…" button | viewer, operator | S |
| P-19 | Sign-in screen fires triage and engine calls before authentication: `Shell.tsx` renders the routed page and header strip under the sign-in dialog. Gate both on `!authRequired`; this also stops Tab leaving the dialog for the background. Separate PR: demo-accounts hint behind a demo-compose-only flag, default off | all | S (2 PRs) |
| P-20 | "Show as cURL" breaks the dead-letter table layout; shift report prints literal `null` | responder, operator | S |

### E2 — Finish the Hub-parity surfaces (v0.13)

| ID | Slice | Effort |
|---|---|---|
| P-49 | First in E2 (P-35 needs it). Demo seed: second version of one definition, a recurring timer, finished runs for the heat tab, one CMMN case; tutorial 01 back in line | M |
| P-30 | Shared list-page kit: `<DataTable>` (column definitions, client sort with `aria-sort`, sticky header, empty row), `<QueryState>`, `useUrlFilters` generalised from `search/urlState.ts`, the existing `<Ts>`, Apply or 400 ms debounce on cross-engine filters. Guard: lint rule against a raw `<table>` outside `DataTable`, burn-down list for the 31 existing tables | M |
| P-31 | Migrate jobs, task browser, definitions, deployments, housekeeping, system info and ops log onto the kit: URL state that survives reload, date-time inputs with quick ranges | L (7 PRs, one per page) |
| P-39 | Nav information architecture, before any entry is added: group the 10 flat top-bar links (operate / browse / admin), `<nav aria-label>` with `aria-current`, visible reason on disabled entries | S-M |
| P-32 | Jobs explorer completes #515: nav entry, engine chips link to `/jobs?engine=&lane=`, Due/Retries/Exception/Definition columns, lane presets, instance links | M |
| P-33 | Engine health: compose and expose what #484 built (lanes, job ages, overdue timers, advisor) with the existing OK/WARN/CRIT `adviceLevel`; no second vocabulary. New fields, zero new engine calls: probe duration, `lastSuccessEpochMs`. Plain label for "vs ref", empty table section hidden, reachable for OPERATOR. After P-90a | S-M |
| P-34 | Definitions page answers "which definitions fail most": Failed and Oldest-failure columns, default sort, link to the filtered search | M |
| P-35 | Definition tabs: `?tab=` in the URL, one-line empty states, job counts link to `/jobs` | S |
| P-36 | CMMN entry point: Cases nav entry and Kind filter (or an explicit "not on this engine" state) | S |
| P-37 | Task browser: clear the hidden selection on filter change; row links to the instance task tab | S |
| P-38 | Last: route smoke spec from one route table, stubbed APIs, axe in light and dark; the a11y guard fails on a route without coverage (12 today) | M |

### E3 — First-visit and on-call usability

On-call part (v0.13, may run before E2: no shell files; the responder rated FIND and FIX "partly"):

| ID | Slice | Effort |
|---|---|---|
| P-40 | Find: omnibox "not found" offers "business keys containing …" (`businessKeyLike` exists) and matching definition names/keys; Definition key filter accepts a partial match | S-M |
| P-46 | Active long-running instance says what it waits on, who holds it and since when; Current-activity column filled for ACTIVE rows | M |
| P-47 | Retry failed job button in the red error banner. Gated actions stay disabled-with-reason (SPEC principle 6) | S |

Shell part (v0.14, after E2):

| ID | Slice | Effort |
|---|---|---|
| P-41 | Visible Help entry: shortcuts dialog plus links to the eight tutorials; one-line product subtitle on the landing page; "Your access" popover behind the role label | S |
| P-42 | Compact engine strip on every page except home (260 px today); default grid column order Status, Definition, Current activity / Error, Failure time, Engine, IDs | S |
| P-43a | Reflow, shell: nav folds into a menu at about 900 px. Acceptance for P-43a/b: no horizontal page scroll at 720 CSS px (1440 at 200 %), grid exempt; no WCAG 1.4.10 claim (that needs 320 px). **Decision D2** | M |
| P-43b | Reflow, content: search rail collapses, the fixed 720 px drawer goes full width | M |
| P-44 | Per-route page title; WCAG 2.2 AA delta (target size 24 px, focus not obscured, 11 px text floor, disabled-label contrast); SPEC §10a edited from 2.1 AA to 2.2 AA in the same slice | M |
| P-45 | Copy pass: no requirement or issue ids in UI text, strip abbreviations spelled out, error banner shows the error class and deepest "Caused by". "Spells" to "episodes" only together with the SPEC §0 glossary line | S |
| P-48 | Sibling compare: grey the button with a reason when no completed sibling exists; offer another version or an active sibling | S |

### E4 — Adoption

| ID | Slice | Rel | Effort |
|---|---|---|---|
| P-50 | Repo page (owner, minutes): description, topics, homepage = demo, Discussions, private vulnerability reporting; SECURITY.md points at the Report-a-vulnerability button | v0.12.1 | S |
| P-51 | README reorder: pitch, three screenshots, demo link, released-image quick start, current release (still says v0.11.1), "Tested against Flowable 6.3 / 6.8 / 7.1 / 7.2 / 8.0" badge fed by the CI matrix, short factual comparison (6.x Admin app, Flowatch, Hub), one line on supported versions and upgrades. CONTRIBUTING: how a fork PR gets its checks | v0.12.1 | S |
| P-52 | Release notes: `.github/release.yml` categories, hand-written "Upgrade notes" block, `CHANGELOG.md` | v0.12.1 | S |
| P-53 | Quick-start `demo` profile in the release compose: two `flowable-rest` containers (no host ports: default credentials) plus a one-shot REST seed, so the console does not open empty. The user downloads only the compose file and today's seed bind-mounts the repo, so the seed ships as a third published image (`release.yml` and `publish-edge.yml`, both registries). Moved out of v0.12.1: it changes the release workflow and P-62 is its test | v0.13 | M |
| P-54 | Attested release images, one mechanism: GitHub build-provenance and SBOM attestation, verified with `gh attestation verify` against the docker.io and the ghcr digest (the compose defaults to docker.io); SHA-pinned actions and `id-token`/`attestations` permissions in `release.yml` and `publish-edge.yml` | v0.13 | S |
| P-56 | Production install path: `docker-compose.prod.yml` (release images, OIDC profile with Keycloak as example IdP, TLS proxy with SSE buffering off, role-split Postgres; no `demo` profile, no dev-password sign-in) and an install page. The docs already promise it. Before the announcement | v0.13 | M |
| P-60 | Land the competitive review doc from its branch with a 2026-12 addendum; close #481 with a per-epic summary | v0.13 | S |
| P-61 | Announcement (owner posts; text drafted in the repo): Flowable forum thread 10888, after P-56 ships. Each release then records the D5 leading numbers: downloads of the `docker-compose.release.yml` release asset, repo unique visitors, stars. Not image pulls: automated pulls dominate them | v0.13 | S |
| P-62 | Install smoke, not a nightly job. PR 1: the release compose with the `demo` profile reaches sign-in and a non-empty triage page inside a time budget; runs against the edge images after `publish-edge.yml` and again in `release.yml` after publish. PR 2: the same for `docker-compose.prod.yml`. Runs on a runner slot inside that slot's harness-port block. After P-53 | v0.13 | M (2 PRs) |
| P-55 | Observability pack per release (alert rules, dashboards, sample scrape config); backend healthcheck in the release compose. After P-70 | v0.14 | S |
| P-59 | `docs/CONFIGURATION.md` generated from Spring configuration metadata with a CI drift check | v0.14 | M |

P-57 and P-58 move to the v0.15 candidates; `linux/arm64` and registry-as-code are cut (§7).

### E5 — Outbound: state leaves the UI (v0.14)

| ID | Slice | Effort |
|---|---|---|
| P-70 | Fleet and incident gauges, zero new engine calls, after P-90a: `inspector_incidents{state}`, `inspector_engine_job_lane{engineId,lane}`, `inspector_engine_reachable{engineId}`. Labels: state, engineId, lane only. An unreachable engine or stalled sampler removes the lane series, never repeats the last value; alert rules pair with SnapshotSamplerStalled. Oldest open incident age from the ledger as `inspector_incident_oldest_open_age_seconds` (the sampler holds no DLQ age). With Alertmanager this meets the outbound criterion for Prometheus fleets | S-M |
| P-71a | Incident-event webhook: one JSON event per ledger transition (OPEN, REGRESSED, GREW SINCE ACK, RESOLVED), at most one per episode and transition (durable sent-marker in a Flyway column, so a restart does not re-send), with a stable dedup key (incident id + episode). Contract: URL and HMAC secret are env refs only, not editable at runtime; URL is https and passes the engine egress policy; redirects off, bounded timeouts, retry x3, never blocks (as R-AUD-07); signature over timestamp + body with a replay window (new work: `AlertWebhookSender` is unsigned). Payload whitelist: signature hash, sanitized message, state, counts, engine ids, deep link; DATA-CLASSIFICATION row. Spec-sync with the SPEC "webhook" candidate and R-AUD-07. Recipe for ntfy and a generic relay only | M |
| P-71b | Webhook operability: sent/failed counters and one alert rule (the sender pattern swallows failures, which would lose RESOLVED); storm cap: above N transitions per minute, one digest event | S |
| P-72 | "Copy summary" as Markdown on incident detail and error-group cards (deterministic, no LLM, sanitized message only) | S |
| P-73 | Per-engine link templates to traces and logs (`{instanceId}`, `{businessKey}`, `{from}`, `{to}`): https only, URL-encoded substitutions, `rel=noopener`, validated at boot and on registry CRUD with the existing ticket-url-template validator | S |
| P-75 | Metrics for single corrective-action outcomes and PENDING rows swept to unknown, with one alert rule | S |

P-74 (incident owner) moves to the v0.15 candidates.

### E6 — Flowable 8.x readiness (v0.14)

| ID | Slice | Effort |
|---|---|---|
| P-80a | System Info renders "table management disabled on this engine" on a 404 (today a generic failure). Stub-tested, harmless on 6.x–8.0 | S |
| P-80b | Gated on the upstream 8.1 release, outside the release plan and no exit criterion: `flowable-81` harness leg, 404/405 normaliser canaries, variable-write body canary | M (3 PRs) |
| P-80c | Behind the P-80b gate: cohort migration uses the returned batch id, search-key lookup as fallback. The batch response is on no released Flowable, so the wire shape cannot be measured yet; the fallback is today's behaviour. On the IRREVERSIBLE migration rail: measured on the `flowable-81` leg first | S-M |
| P-81a | Spike: measure `validate-migration` on the 8.0 harness (present at 8.0.0, absent at 7.2.0) | S |
| P-81b | Engine-validated migration on 8.0+: capability `migrationValidation`; call `validate-migration` (side-effect-free POST, treated as a read) in pre-check and cohort analysis; engine messages next to the static diff; `engineValidated=true` only then; findings stay advisory-only. Static rule for changed multi-instance configuration (upstream #4360). Correct SPEC §5 and §11 | M |
| P-82 | **Not built (D4, 2026-12-26).** Engine advisory notice, after P-91, last in v0.14. Reconcile with R-L3-06 first (registry `advisories` list, enabled-with-warning verbs): preferred is R-L3-06 as registered plus a shipped default catalog; otherwise amend register and ARCHITECTURE. Visible to every role (advisories are public, the version is already shown to VIEWER). Entries carry upstream id and link, "no fixed version" where true. Never a clean "0 advisories": "no catalog entry for this version (catalog as of <date>); not a clearance". UI warning when the catalog is older than N days. Version match only, labelled. Freshness check in the advisory workflow, not the test nightly. **Decision D4** | M |
| P-84 | Delete-job confirm warns when the job is locked and shows the lock expiry (upstream bug #4364 freezes the instance until then; remove the warning when it is fixed) | S |

P-83 and P-85 move to the v0.15 candidates.

### E7 — Engineering health

| ID | Slice | Rel | Effort |
|---|---|---|---|
| P-91 | Move the `supply-chain` job from `nightly.yml` to its own scheduled workflow and teach `nightly-watchdog.yml` to ignore it (cause of 20 of the 26 red runs in the last 60; its advisory issue already exists, #447). Watchdog comments on the red-nightly issue when the failing job set changes | v0.12.1 | S |
| P-02b | Spring Boot 4.2.1 (#823) as its own slice with spec-sync (the stack pin says 4.1.x) and the #733 re-check comment. After P-04 | v0.13 | M |
| P-90a | Health probe reads 8 days of snapshot rows seven times per engine every 30 s (PROC_STARTED three times) on the pool the fail-closed audit needs: one aggregate read per engine per cycle, `probeAll` bounded by its own semaphore of the fan-out size (not `SearchService.engineSlots`, which interactive search needs), cycle timer metric. RED test counts queries. P-33 and P-70 follow it | v0.13 | M |
| P-90b | Lane counts on the BACKGROUND lane; IDM/DMN probes cached; `engineInfo` stays INTERACTIVE | v0.13 | S |
| P-92 | Jackson 3 (#733) preparation on Jackson 2: frozen golden corpus of audit payloads including stored jsonb text and chain hashes. Test-only (No-RED trailer) | v0.13 | M |
| P-93a | Flip the code default `cspReportOnlyOrDefault()` to enforce; it fails open today when the key is absent | v0.13 | S |
| P-97a | Store a max line count per `MainClassLineLimitArchTest` allowlist entry so it can only shrink (`CorrectiveActionService`: 1,712 lines, 1,565 when allowlisted); new issue, and the test's reason check (today it wants #475 or #474) accepts that number. Before P-12 and P-13a | v0.13 | S |
| P-98b | #792 steps 2 and 3 (`scripts/pr-queue.sh`, test-first with the selftest) | v0.13 | S |
| P-98c | GOAL-CATALOG BUILT flags and SPEC §12 re-audit; add the three persona scripts and the admin run to `docs/usability/MISSIONS.md` as new missions (M1-M16 and a runner exist), reconstructed from the review's task lists. Before the usability re-test | v0.13 | M |
| P-100 | **Decided 2026-12-26: the requirement was corrected (#892).** R-NFR-03 deviation: triage refresh throttle keyed per principal with 429 + Retry-After (today one global `AtomicLong`), or change the requirement | v0.13 | S |
| P-93b | Remove `unsafe-eval`/`unsafe-inline` from `script-src` in `frontend/nginx.conf` (the SPA document's CSP comes from nginx) and the P-56 proxy; violations collected by a `securitypolicyviolation` listener in the e2e suite, no report endpoint; `style-src 'unsafe-inline'` stays | v0.14 | M |
| P-95 | Coverage floors on action, security, migration and registry packages at today's value (pom only, No-RED trailer) | v0.14 | S |
| P-96 | Search: one fresh count-only dead-letter query per engine per search (`size=1`, same tenant filter); skip the per-row dead-letter GETs only when its total is 0. Not the health snapshot: it is 30 s or more old and a job dead-lettered in that window would render as not failed. ARCHITECTURE §2.3 updated in the same slice | v0.14 | S-M |
| P-97b | Split `CorrectiveActionService` by verb family, one move-only PR per family (No-RED trailer). Last in v0.14 | v0.14 | L |

Owner settings from P-98 (delete-branch-on-merge, 110 merged branches, ruling on four no-PR
branches on #568, #811) sit with P-50. P-94, P-99 and pitest move to the v0.15 candidates.
Split ids (P-02, P-13, P-43, P-71, P-80, P-81, P-90, P-93, P-97, P-98) and P-95b (now P-116)
are retired.

### E8 and parked slices — v0.15 candidates (demand-gated, D6)

Nothing here starts before the D5 signal; then at most three are picked.

| ID | Slice | Effort |
|---|---|---|
| P-110 | "This run against typical" on the instance overlay (#787 item 2) | M |
| P-111 | Stalled lane: per-definition expected duration, Stage-0 row "Running longer than expected" | M |
| P-112 | Suspend/activate including N running children as a bulk job; needs a tier ruling (all bulk is ADMIN today) | M |
| P-113 | Variable change history from `historic-detail` (spike first; masked variables per #739) | M |
| P-114 | Suspend reason and review-by date (R-BAU-06), inline | S |
| P-115 | Instance bundle download (R-L3-03: ZIP + manifest, audited, masked variables per #739) | M |
| P-74 | Incident owner: a full mutating endpoint; fold into the existing acknowledge (who/when/reason) unless a difference is shown | M |
| P-83 | External-worker "Release lock (unacquire)". The BFF speaks as the worker (workerId = lockOwner) and a live worker can double-execute: tier 2, required reason, server-fresh lock read-back, whitelist `/unacquire/jobs/{jobId}` only, wire shape measured on 7.1 and 8.0 first; the verb's "what it preserves" text states the 8.0 difference (unacquire also releases the exclusive scope lock) | M |
| P-85 | Wire additions, one PR each: `completedBy` (7.2+), `endUserId`/state (8.0+), exclude-keys filter (7.2+) | M (3 PRs) |
| P-57 | Helm chart, lint only; opens on the first outside request (**D3**) | M |
| P-58 | Docs site: Pages over PRODUCT-GUIDE, OPERATOR-QUICK-START and the tutorials only | S-M |
| P-94 | OpenAPI: shared ProblemDetail schema, then oasdiff gate | M (2 PRs) |
| P-116 | Report-only pitest, outside the test nightly | M |
| P-99 | Frontend `unwrap` helper, `queryKeys` factory, AG Grid modules with bundle ceiling | M (3 PRs) |

## 4. Sequencing

1. E0 now. It does not block other merges: the nightly is not merge-blocking and the supply-chain PR check is path-filtered. P-91 lands first, since the nightly criterion is measured from it. P-50 to P-52 run in parallel; P-03 and P-51 land before P-04 cuts the release.
2. v0.13 starts with P-97a, then E1. P-10 and P-11 first: they are safety defects. P-12 before any D1 answer.
3. P-40, P-46 and P-47 may run next; they serve the FIND and FIX steps of the incident arc.
4. E2: P-49, P-30, P-39, then P-31 to P-37 (they depend on the kit); P-33 after P-90a. P-38 lands last and locks the result.
5. P-53, P-56 and P-54 share no product code and may start beside E1/E2; P-62 follows P-53 and P-56 and must be green before the cut. P-61 (announcement) follows the release that contains P-56. The remaining v0.13 E7 slices fit between epics; P-92 and P-98c run in parallel at any time.
6. v0.14: P-70 before P-71a/b (smallest, highest outside value), E3 shell part, E6 (P-80a first, P-82 last), then P-55, P-59 and the E7 rest. Slip order for v0.13 (about 50 PRs): P-36, P-34, then P-35, P-37, P-100, P-60, P-92, P-98b; E1, P-56 and P-62 never slip. Slip order for v0.14: P-48, P-45, P-59, then P-97b.
7. A usability re-test gates each minor release: same three personas and committed missions (P-98c), on the dev stack with one dev and one prod-tagged engine, not the public demo (two testers fired a real retry there), plus an admin run for housekeeping, migration and access. The judge is the `usability-testing` skill's tester agents; results are stored under `docs/usability/results/`. Operator tasks 3, 5 and 6 fail today.

## 5. Exit criteria ("very good")

- Usability (v0.13): all 21 persona tasks (viewer 6, responder 7, operator 8) either complete or are refused with an explicit role reason; operator task 3 (migration) also completes as admin. No high finding open; every tier-0 action leaves a persistent outcome line; every failed request is visible.
- Coverage (v0.13, P-38): every route has e2e and axe coverage; all list pages keep state across reload.
- Nightly (v0.14): at least 25 green of 30 consecutive runs counted from the P-91 merge. For v0.13: no red nightly from a non-test cause since P-91.
- Install (v0.13): P-62 is green on the edge images of the release commit — seeded console in under 10 minutes from the README, and a production install (OIDC + TLS) from one documented path.
- Outbound (v0.14): an incident transition reaches an external channel without anyone looking at the UI. Proof: an e2e test that receives the webhook event, or a fired alert rule on the dev stack.
- Engine (v0.14): the CI matrix covers the newest Flowable released at release time; System Info is honest when table management is off.
- Adoption (D5): within 90 days after P-61 is posted, at least one issue, discussion or forum reply from a non-owner that describes their own install. Leading numbers: compose-asset downloads, unique visitors, stars (P-61). If the date passes with zero: no feature epic starts, outreach only.

## 6. Decisions for the owner

All six are decided. The text before each ruling is the panel's question as it was put.

- **D1 — Overturn single-click for Retry job outside prod (P-12b)?** One click for tier-0 verbs is a recorded MUST-v1 decision; three of three testers fired an action they meant to preview, on DEV engines only. Recommendation (all five seats; the round-1 dissent is withdrawn): no amendment now — ship P-12, re-test on one dev and one prod-tagged engine. Trigger: if any tester again fires Retry job on a non-prod engine while meaning to preview, P-12b ships. Suspend/Activate stays single-click in every environment either way. **Ruling 2026-12-26:** recommendation accepted. Retry job stays one click outside prod; P-12b ships only on the written trigger.
- **D2 — Mobile (P-43a/b).** Recommendation (all seats with a position): reflow only, measured as no page scroll at 720 CSS px; no phone design; no WCAG 1.4.10 claim. **Ruling 2026-12-26:** recommendation accepted. Reflow only, no phone layout.
- **D3 — Helm (P-57) against production compose (P-56).** Recommendation: compose in v0.13, before the announcement; Helm waits for the first outside request (no issue has asked for one). No dissent (product withdrew in round 2). **Ruling 2026-12-26:** recommendation accepted. Production compose before Helm; Helm waits for the first outside request.
- **D4 — Advisory notice (P-82).** A maintenance duty per release. Recommendation (product, operator, engineer): build it under the P-82 conditions, last in v0.14 so it cannot delay P-70/P-71; operator prefers R-L3-06 as registered. Dissent: skeptic would ship only the engine version, an upstream link and hardening notes (S); there is no reader yet; the skeptic calls the conditioned build acceptable. **Ruling 2026-12-26:** the advisory notice (P-82) is not built.
- **D5 — Adoption goal.** Recommendation (all seats): "one outside fleet uses the console", measured by the §5 adoption line. The date is a rule, 90 days after P-61 is posted; the owner accepts it and the fallback. #106 stays parked; #492 stays closed. **Ruling 2026-12-26:** recommendation accepted. One outside fleet uses the console within 90 days after P-61 is posted.
- **D6 — Who opens the v0.15 candidates.** Recommendation: the owner, at most three, and none before the D5 signal. **Ruling 2026-12-26:** recommendation accepted. The owner alone opens the candidates, at most three.

Two more rulings of 2026-12-26:

- **P-45e** is closed without a change: "episode" already means something else in the specification.
- **Release:** v0.13.0 is cut from `main`; v0.12.1 is skipped.

## 7. Explicitly not in this package

| Item | Reason |
|---|---|
| MCP server (#492) | Closed as not planned 2026-11-18 (parking decision); no pilot user. Camunda 8.9 and Kestra now ship one: record the market state in `AGENTIC-ACCESS.md`, reopen criteria unchanged |
| Remediation playbooks (#106) | R-GOV-08 demand trigger not met; needs real operator traffic |
| In-product LLM summaries, natural-language search | SPEC §11 (no query language); provider governance undecided |
| Bulk change-state / batch variable set | Large and high-risk; revisit with operator demand |
| Live token counts per node on the definition page | Needs a cost spike on three engine versions |
| GraalVM single binary, i18n | Decided in SPEC ("No GraalVM native", §10; English-only UI, §11 R-UXQ-07) |
| Kubernetes Operator, Backstage plugin | Not proposed by any lens; no demand |
| `linux/arm64` images, cosign, registry-as-code, SSE per-user subscriber cap | No demand; one attestation path is enough (P-54) |
| Upgrade-readiness scan of definitions (Jackson 3, serializable, scripts) | Most-read 2026 forum topic; revisit with the D5 signal |
| Watchlist / favourites | Low value while there is one operator; saved views cover most of it |
| #787 item 1 (per-flow heat), item 3 (cohort split) | Parked by owner until the Heat tab is in use |
| TypeScript 7 (#585) | Still blocked upstream (re-checked 2026-12-25) |
| Command palette beyond ID resolution | Low; revisit with P-41 feedback |

## 8. Panel review

Editor check: claims about this repo's code and docs were re-read before use. GitHub, Docker
Hub and upstream Flowable state (issues, commits, release tags, run tallies, download and
visitor counts) is the panel's own output (read with `gh` and from primary sources), not
re-checked by the editor.

### Round 1

Ratings — product: good · operator: good · UX: good · engineer: good · skeptic: good.

Applied:

- Draft errors: P-12 (tier 0, toast exists), P-14 and P-15 causes, P-33 (mostly built in #484), P-70 (no DLQ-age field), P-71 (sender is unsigned), P-91 (20 of 26; issue exists), §4 step 1, §7 SPEC claim, Flowatch, #492 and 8.1 wording.
- Releases: P-50 to P-53 and P-91 into v0.12.1; P-56 into v0.13; on-call E3 ahead of E2, shell part to v0.14; Boot 4.2.1 out of the patch; E8, P-74, P-83, P-85, P-57, P-58, P-94, P-99, pitest to demand-gated candidates.
- One slice = one PR; ten slices split; P-31 to L; P-10, P-74, P-115 to M; P-12, P-54, P-91 to S.
- New: P-12b, P-39, P-61, P-62, P-100, D6. Contracts added to P-71a, P-73, P-82, P-83, P-13a, P-30, P-47. §5 made testable.

Rejected:

- Confirm for Retry job in every environment as the default (UX, skeptic, engineer): recorded MUST-v1 decision, prod two-step and toast exist, testers saw DEV engines only. Kept as D1 option P-12b.
- P-114 into E1 and a reason field on Retry (operator): UX dissent, and P-114 fails the D5 test.
- P-56 in v0.14 (engineer): it is a top-4 blocker and the announcement needs it.
- Helm in v0.14 (product): three seats defer it; no request exists.
- P-82 shrunk to a link (skeptic): three seats build it; kept as D4 dissent.
- P-97 parked (skeptic): the class grew from 1,565 to 1,712 lines; P-97a is S.
- P-46 slips to pay for P-56 (product): the responder arc wins; shell slices slip instead.
- P-70 and P-75 into v0.13 (product, operator): P-70 depends on P-90a and v0.13 is full.

### Round 2

Ratings — product: good · operator: good · UX: good · engineer: good · skeptic: very good.
All seats confirmed the round-1 changes as resolved or soundly rejected. No two seats
conflicted on a required change; operator and engineer asked for the same P-96 fix.

Applied (required):

- P-53 (product): the seed bind-mounts the repo, the user downloads one file. Now M, seed as a third published image, moved to v0.13 next to its test P-62. P-03 and P-51 land before P-04.
- P-61, §5, D5 (product): pull counts replaced by compose-asset downloads, visitors and stars; date fixed as 90 days after P-61.
- P-80c (operator): behind the 8.1 gate; no released engine returns the batch id.
- P-96 (operator, engineer): fresh `size=1` dead-letter count per engine instead of the 30 s health snapshot; P-90a dependency dropped.
- P-12, D1 (UX): Suspend/Activate is single-click everywhere; the prod two-step covers side-effect verbs only. D1 trigger written down.
- P-11, P-12, P-13a (UX): one shared outcome line; it replaces the toast for tier-0 inline verbs.
- P-03 (engineer): the release body is in `release.yml`, not `cut-release.yml`.
- P-62, §5 Install (engineer): trigger, image source and runner slot named.

Applied (optional): slip orders for v0.13 and v0.14; id hygiene (P-90a, P-13a, P-98b/c, P-95b to P-116); P-39 and P-70 to S-M; P-71a retry, sent-marker and https; P-19 cause; P-10 form replaced; P-90a own semaphore; P-97a reason check; P-98c missions; P-54 docker.io digest; P-82 role visibility; P-83 and P-84 notes; No-RED on P-92 and P-95; §5 labels and outbound proof; §4 "each minor release" and a prod-tagged dev engine; §6 positions.

Rejected:

- P-53 stays in v0.12.1 with a seed image (product, first option): it would change the release workflow just before the cut with no smoke test. Product's second option taken.
- Pull counts kept with a baseline (product, alternative): the number does not track adoption.
- P-80c as a stub-tested parse now (operator, alternative): the project rule is no mocked Flowable responses; the fallback already works.
- P-96 on the snapshot with a max age (engineer, alternative): one fresh call keeps the saving and the status rule.
- Grid column-order half of P-42 into v0.13 (UX, optional): v0.13 is full and it needs a new split.

### Round 3

Ratings — product: very good · operator: very good · UX: very good · engineer: very good ·
skeptic: very good. No required change. D4 dissent (skeptic) stands as recorded, not blocking.

Optional remarks, left for the slice that implements each:

- P-56: say how the production compose reaches a user who does not clone the repo (second release asset).
- P-61: GitHub traffic keeps 14 days; record the 14-day window on release day.
- P-70: `inspector_engine_reachable` stays present at 0 for an unreachable engine; only the lane series are removed.
- P-71a: the webhook host gets its own allowlist entry, not the engine allowlist; state whether plain http is allowed on a dev-tagged deployment (ntfy on a LAN).
- P-80b: a scheduled check for a new flowable-engine release tag opens the issue that starts the slice.
- P-82: name N (for example 90 days) for the stale-catalog warning.
- P-54: the P-53 seed image is in the attestation scope.
- P-62: in `release.yml` the smoke runs before the "GitHub Release" step, so a red smoke stops the release.
- P-47, P-18: reuse `InlineConfirm`, the P-11 outcome line and one hint component; no new variant.
- §4: if v0.13 runs long, an install-only release (E1, P-53, P-54, P-56, P-62) may carry the announcement.
