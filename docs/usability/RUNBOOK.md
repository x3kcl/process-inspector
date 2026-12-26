# 🔁 USABILITY RUN — how to spin it up (on demand or nightly)

The reusable, goal-based usability harness. Three artifacts, one entry point:

| Artifact | Role |
|---|---|
| `docs/usability/GOAL-CATALOG.md` | **Evaluator-only** rubric registry: one goal per register requirement (120 IDs), testability class, BUILT state, fixture gaps, run protocol, exit gate, result schema. Version-bump on every change — verdicts are only comparable within one catalog version. |
| `docs/usability/MISSIONS.md` | **Tester-visible** briefs: 12 standard incident narratives (M1–M12) bundling the UI-class goals into realistic arcs, with `{{PLACEHOLDER}}` tokens the runner fills from live engine state, plus M13 — an A/B-protocol-only mission (R1 attention-ordering comprehension, ALARM-COST-MODEL.md §8) never included in the standard set, and M14–M16 — the August-surfaces set (attention badge, LIKELY self-heal decision, episode-attributed actions; issue #478), also outside the standard set because they need a flag-on BFF and two staged fixtures, and M17–M20 — the persona set (issue #884), the usability re-test that gates a minor release: M17 (user `viewer`, wave 1, read-only), M18 (`responder`, wave 2, serialized), M19 (`operator`, wave 2, serialized) and M20 (`admin`, wave 3, exclusive, last). The persona set is not part of the standard run either: the runner takes it only with `set: "persona"` and then runs the four in that order; it needs a stack with one `dev` and one `prod`-tagged engine (M17 STAGING). Never show testers the catalog. |
| `.claude/workflows/usability-run.js` | The runner: stages fixtures → runs missions serially with naive Sonnet testers over the playwright MCP → ground-truth-verifies mutations over engine REST → restores fleet staging → reconciles to a gate verdict + `results.jsonl` + `RUN-REPORT.md`. |

## Prerequisites
1. Engine matrix + Postgres up: `docker compose -f docker/docker-compose.dev.yml up -d`
   (engines :8081/:8082/:8083/:8084, PG :5433).
2. BFF up on :8085: `cd backend && ENGINE_A_PASSWORD=test ENGINE_B_PASSWORD=test ENGINE_7_PASSWORD=test mvn spring-boot:run`.
3. Frontend dev server on :5173: `cd frontend && npm run dev` (or pass `app` arg pointing
   at a packaged BFF serving the SPA).
4. The `playwright` MCP server connected (`.mcp.json`, dockerized, host network).
5. Seeding is handled BY the run (stage phase runs `docker/seed.sh`, idempotent — it also
   seeds the usability fixtures F-G1 wide parent + F-G6 hostile instance).

## On-demand (any Claude Code session in this repo)
Ask: **"run the usability-run workflow"** — or explicitly:
```
Workflow({ name: "usability-run",
           args: { runId: "<date>-adhoc",
                   resultsDir: "docs/usability/results/<date>-adhoc" } })
```
Useful args: `missions: ["M1","M3"]` (subset re-test after a fix — re-test with the SAME
missions that found the defects, per the skill's exit gate), `testerModel`, `app`, `bff`.

## Nightly
The run needs a live Claude session (agents + MCP), so it rides Claude Code scheduling,
not GitHub Actions:
- **Scheduled agent (recommended):** `/schedule` a nightly routine in this repo with the
  prompt: *"Ensure the dev stack is up (compose + BFF + frontend, see
  docs/usability/RUNBOOK.md), then run the usability-run workflow with runId
  nightly-<date> and resultsDir docs/usability/results/nightly-<date>; compare
  results.jsonl against the previous nightly (same catalogVersion): any yes→no flip or
  new Sev1/Sev2 fails the night — open a summary + push the report."*
- **Or host cron:** `claude -p '<same prompt>' --permission-mode acceptEdits` from the
  repo at 02:00.
- Statistics: nightly gate missions run N≥3 testers (pass `missions` repeated / bump N in
  the script's loop — see GOAL-CATALOG "Nightly statistics"); single-tester passes are
  flukes with stochastic agents. Track step-count drift, not just verdicts.

## Safety invariants (the run enforces these — don't relax them)
- Wave order is load-bearing: read-only → mutating serialized → fleet-staging exclusive;
  M7 last of wave 2 (consumes audit rows). One shared browser ⇒ missions never parallel.
- Destructive verbs ONLY against `uxrun-*`-tagged sacrificial fixtures.
- Fleet stages (engine stop, prod flip, read-only flip) are restored AND verified by
  post-hooks; a run that can't verify restoration must say so in the report.
- Testers get briefs only; catalog + BUILT flags stay evaluator-side (hallucination
  canaries depend on it).
- Prod engines: NEVER. This harness is dev-stack-only by construction (S3 rule,
  TEST-STRATEGY §10).

## Learnings from the 2026-07-10 baseline run (fix before next run)
- **F-G7 engine-down** must target a REGISTERED engine (the DB registry holds only
  engine-a/b/7 — `engine-legacy` is a bare container the BFF never queries). Also:
  stopping a shared-box container needs the human to explicitly authorize it in their
  prompt (the safety layer rightly blocks an un-named `docker stop`); nightly prompts
  must name it.
- **F-G2 prod-flip is impossible via the registry API on a localhost stack** — the SSRF
  rails themselves refuse it (prod⇒https + address denylist; correct product behavior).
  Since #984 `engine-b` is tagged `prod` in the shipped registry, so prod-friction arcs
  (R-SAFE-03, typed prod tokens) run on any stack whose Postgres was seeded after that; an
  older one still says `dev`: reset its Postgres, or the arcs score blocked-by-environment.
- **M8 placeholders** drifted (unresolved `{{...}}` ⇒ mission skipped): the briefs agent
  must receive every placeholder the stager could not produce as an explicit degraded
  entry, and per-mission placeholder subsets should be validated before the wave starts.
- **Tester session plumbing**: the SPA stores Basic creds in sessionStorage; a stray
  server session cookie survives `sessionStorage.clear()` and puts testers on a
  cookie-CSRF path real SPA users never take (403 wall in M5/M6). Tester preambles must
  sign in through the SPA form only and treat any 403-wall state as
  blocked-by-environment early (the wrong-reason 403 copy it exposed is nonetheless a
  real product finding).

## Relationship to the register
This harness is the standing rehearsal for **R-TEST-08** (UAT) and the seed of
**R-BAU-09** (training profile: seeded scenarios + scripted reset = `seed.sh` + waves).
The M6 human UAT still runs with practicing engineers; agents keep it honest in between.
