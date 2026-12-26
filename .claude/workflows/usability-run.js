export const meta = {
  name: 'usability-run',
  description: 'Goal-based usability run: stage fixtures, drive 11 incident missions with naive Sonnet testers via Playwright MCP, ground-truth-verify, reconcile to a gate verdict',
  whenToUse: 'Prove the inspector ergonomics against docs/usability/GOAL-CATALOG.md — on demand or nightly. Requires the dev stack (engines + BFF :8085 + Vite :5173) up and the playwright MCP connected.',
  phases: [
    { title: 'Stage', detail: 'verify stack, seed, extract placeholders, seed uxrun cohorts' },
    { title: 'Missions', detail: 'serialized naive testers (one shared browser)' },
    { title: 'Evaluate', detail: 'ground-truth merge + reconciliation + gate verdict' },
  ],
}

// ---- parameters (all overridable via args) ------------------------------------------
// The Workflow tool's `args` input arrives JSON-stringified rather than as a live object
// in some invocation paths (confirmed by direct diagnostic 2026-07-16) — `args?.foo` on a
// string is always undefined, so every override silently fell back to its script default
// with no error. This is the actual root cause behind issue #215's app/bff/runId mismatch;
// the earlier fix only added the log() tripwire below, which reports the (still-wrong)
// resolved values without explaining why they were wrong. Parse defensively either way.
function parseArgs(raw) {
  if (typeof raw !== 'string') return raw
  try {
    return JSON.parse(raw)
  } catch {
    log(`args was a non-JSON string, ignoring and using script defaults: ${raw}`)
    return undefined
  }
}
const ARGS = parseArgs(args)
const REPO = ARGS?.repo ?? '/home/flapci/workspace/pi-usability'
const APP = ARGS?.app ?? 'http://localhost:5173'
const BFF = ARGS?.bff ?? 'http://localhost:8085'
const RESULTS_DIR = ARGS?.resultsDir ?? `${REPO}/docs/usability/results/latest`
const RUN_ID = ARGS?.runId ?? 'adhoc'
// Wave order is load-bearing: read-only first, mutating serialized, fleet-staging last,
// M7 after M1/M3/M4 (it consumes their audit rows). See GOAL-CATALOG "RUN PROTOCOL".
// M11 added (issue #205 usability-coverage extension) — wave 1, read-only, same class as
// M10's own addition in #98; missing from this list until now (a real gap, not deliberate).
// Sets (issue #884): `standard` is the incident run above. `persona` is the release-gate
// re-test (docs/IMPROVEMENT-PACKAGE-2026-12.md §4.7, §5): viewer, responder, operator, then
// the admin run; read-only first, the mutating ones serialized, the destructive admin run last.
// It needs a stack with one dev and one prod-tagged engine (MISSIONS.md M17 STAGING).
const MISSION_SETS = {
  standard: ['M1', 'M2', 'M9', 'M10', 'M11', 'M3', 'M4', 'M7', 'M5', 'M6', 'M8'],
  persona: ['M17', 'M18', 'M19', 'M20'],
}
const MISSIONS = ARGS?.missions ?? MISSION_SETS[ARGS?.set ?? 'standard'] ?? MISSION_SETS.standard
// Extra staging for the persona set, appended to the stage prompt only when one of its missions
// runs (the standard run's stage prompt stays byte-identical). Source: the STAGING blocks of M17-M20.
const PERSONA_STAGE = MISSIONS.some((m) => MISSION_SETS.persona.includes(m)) ? `
7. PERSONA SET (M17-M20), same dedupe-by-business-key rule as step 5. First GET ${BFF}/api/engines (curl -su viewer:dev): the registry must hold at least one engine tagged dev and one tagged prod; if not, return ok:false with the note "persona set needs a dev and a prod-tagged engine (MISSIONS.md M17 STAGING)". Then seed over engine REST:
   - uxrun-m18-order-1: one demoFailingPayment instance on the dev engine (amount 100, divisor 0); the business key must hold the word "order", the only clue the brief gives. Verify it is dead-lettered.
   - uxrun-m19-1..4: four demoFailingPayment instances on the dev engine and uxrun-m19-p1..p2 on the prod-tagged engine; make sure demoFailingPayment has two deployed versions (as for uxrun-m4).
   - one demoTimerWait instance (businessKey uxrun-m19-timer), one demoUserTask instance with an unassigned task that has candidate group support-team (uxrun-m19-task; clear the assignee and add the identity link over engine REST if the definition sets neither) and one CMMN case on engine-a (uxrun-m19-case; note it in degraded if no case definition is deployed).
   - uxrun-m20-old-1..3 and uxrun-m20-keep: four instances of a definition that completes at once (demoOrder), verified ended.
   - MIGRATE_ID must be on the OLD version of its definition; if an earlier mission moved it, start a fresh old-version instance and return that id instead.` : ''
const TESTER_MODEL = ARGS?.testerModel ?? 'sonnet'

const MISSION_USER = {
  M1: 'responder', M2: 'responder', M9: 'responder', M10: 'viewer', M11: 'viewer',
  M3: 'operator', M4: 'operator', M7: 'operator',
  M5: 'viewer', M6: 'operator', M8: 'registry-admin',
  // invoked explicitly only (config-staged or staged sets; see each mission's STAGING)
  M12: 'operator', M13: 'viewer', M14: 'viewer', M15: 'responder', M16: 'operator',
  // persona set (#884)
  M17: 'viewer', M18: 'responder', M19: 'operator', M20: 'admin',
}

// Log the resolved targets up front — issue #215 (2026-07-16 run) found that an `args`
// object CAN silently fail to reach this script (every param fell back to its default,
// including RUN_ID, even though `args` was passed correctly to the Workflow tool call),
// which sent the entire mission fleet at the shared default stack instead of an intended
// isolated instance without any error. This is the cheapest possible tripwire: the
// mismatch is visible in the progress log within seconds instead of discovered after a
// multi-hour run completes.
log(`Targets: repo=${REPO} app=${APP} bff=${BFF} runId=${RUN_ID} missions=${MISSIONS.join(',')}`)

// ---- schemas -------------------------------------------------------------------------
const STAGE_SCHEMA = {
  type: 'object', required: ['ok', 'placeholders'],
  properties: {
    ok: { type: 'boolean' },
    placeholders: { type: 'object', additionalProperties: { type: 'string' } },
    seedFingerprint: { type: 'string' },
    notes: { type: 'array', items: { type: 'string' } },
    degraded: { type: 'array', items: { type: 'string' } },
  },
}
const TESTER_SCHEMA = {
  type: 'object', required: ['mission', 'tasks'],
  properties: {
    mission: { type: 'string' },
    user: { type: 'string' },
    tasks: {
      type: 'array', items: {
        type: 'object', required: ['n', 'verdict'],
        properties: {
          n: { type: 'integer' },
          verdict: { enum: ['yes', 'yes-with-struggle', 'no', 'blocked-by-environment'] },
          answer: { type: 'string', description: 'your conclusion/answer for the task, 1-3 sentences' },
          citations: { type: 'array', items: { type: 'string' }, description: 'verbatim on-screen text that grounded the answer' },
          interactions: { type: 'integer' },
          firstSignal: { type: 'string', description: 'what first told you it worked / you were on track' },
          wrongTurns: { type: 'array', items: { type: 'string' } },
          confusion: { type: 'array', items: { type: 'string' }, description: 'verbatim misleading/unclear on-screen text + why' },
          gaveUpWhere: { type: 'string', description: 'on verdict=no: where you expected the affordance to live' },
          // Optional, M13-only (ALARM-COST-MODEL.md §8.5's time-to-first-relevant-card
          // metric). Every other mission leaves this absent — not in `required`, so
          // schema validation for the standard 12-mission run is completely unaffected.
          timings: {
            type: 'object',
            description: 'M13 task 1 ONLY: wall-clock ISO timestamps for the A/B benefit metric.',
            properties: {
              landingIso: { type: 'string', description: "ISO timestamp captured immediately after browser_navigate('/') succeeds" },
              firstDrillIso: { type: 'string', description: "ISO timestamp captured immediately after the first successful navigation into the planted class's detail page" },
            },
          },
        },
      },
    },
    messagesCorpus: { type: 'array', items: { type: 'object', properties: { quote: { type: 'string' }, tag: { enum: ['fine', 'confusing'] } } } },
    protocolNotes: { type: 'array', items: { type: 'string' } },
  },
}
const HOOK_SCHEMA = {
  type: 'object', required: ['ok'],
  properties: {
    ok: { type: 'boolean' },
    groundTruth: { type: 'array', items: { type: 'string' }, description: 'engine-verified facts about what the tester actually changed' },
    restored: { type: 'boolean' },
    notes: { type: 'array', items: { type: 'string' } },
  },
}
const RECON_SCHEMA = {
  type: 'object', required: ['gate', 'themes'],
  properties: {
    gate: { enum: ['pass', 'fail', 'fail-expected-gaps-only'] },
    themes: { type: 'array', items: { type: 'object', required: ['title', 'sev'], properties: { title: { type: 'string' }, sev: { enum: ['Sev1', 'Sev2', 'Sev3', 'Sev4'] }, surfaces: { type: 'integer' }, evidence: { type: 'string' } } } },
    missionVerdicts: { type: 'array', items: { type: 'string' } },
    reportPath: { type: 'string' },
  },
}

// ---- shared prompt fragments ---------------------------------------------------------
const PROTOCOL = `
TESTER PROTOCOL (mandatory):
- You are a NAIVE first-time user of this tool. You have general engineering literacy but
  you must ground EVERY claim in on-screen text you actually saw — quote it. An answer
  without a citation is worthless. Do not use prior knowledge of workflow engines to skip
  reading the UI.
- Drive the REAL UI via the playwright MCP tools (load them via ToolSearch: browser_navigate,
  browser_snapshot, browser_click, browser_fill_form, browser_press_key, browser_take_screenshot,
  browser_evaluate). Never read the app's source code. Never call its HTTP API directly —
  EXCEPT commands this brief explicitly hands you to run.
- SETUP (allowed, not part of the test): navigate to the app; if a previous user's session
  is active (check the header/user identity), sign out if you can find it, else
  browser_evaluate sessionStorage.clear() + localStorage.clear() and reload until you get
  the sign-in form. Sign in as the user stated below (password: dev).
- Before every interaction state: "I expect <action> will <outcome>". Wrong turns are data.
- GIVE-UP RULE (hard): a task ends verdict=no at the FIRST of: 15 UI interactions for that
  task, 3 distinct strategies exhausted, 2 consecutive interactions yielding nothing new,
  or the same element tried twice with the same result. On give-up record your last
  hypothesis and WHERE you expected the affordance to live. Giving up honestly is a GOOD
  outcome; brute-forcing ruins the data.
- NEVER re-submit an action that changes data because you saw no feedback — if you are
  tempted to, that is itself a finding (record it as such and move on).
- Quote verbatim every notable message you meet (errors, confirmations, banners) in
  messagesCorpus, tagged fine/confusing.
- Your structured output is the deliverable: fill every field of the schema per task.`

// M13-only timing instruction (ALARM-COST-MODEL.md §8.5): the time-to-first-relevant-card
// metric needs two wall-clock timestamps the harness cannot observe itself (the tester's
// own browser actions), so the tester captures and reports them. Appended to the PROTOCOL
// only for M13 — every other mission's prompt is byte-for-byte unchanged.
const M13_TIMING_INSTRUCTION = `
- M13 ONLY (ALARM-COST-MODEL.md §8.5): immediately after your FIRST successful
  browser_navigate('/') this mission, call browser_evaluate(() => new Date().toISOString())
  and remember the result as landingIso. Immediately after you first successfully navigate
  into a specific failure class's detail page (task 1's drill), call
  browser_evaluate(() => new Date().toISOString()) again and remember that as
  firstDrillIso. Report both on task 1's result as timings: { landingIso, firstDrillIso }.`

function testerPrompt(mission, user, brief) {
  const timingNote = mission === 'M13' ? M13_TIMING_INSTRUCTION : ''
  return `You are a support engineer usability-testing an internal "Process Inspector" web
app at ${APP}. Sign in as user "${user}" (password "dev").
${PROTOCOL}${timingNote}

YOUR MISSION (${mission}):
${brief}`
}

// ---- Phase: Stage ----------------------------------------------------------------------
phase('Stage')
log('Verifying stack, seeding, extracting placeholders')
const stage = await agent(`You are the STAGER for a usability run of the Process Inspector.
Work with Bash from repo ${REPO}. Engines: engine-a http://localhost:8081, engine-b :8082,
engine-7 :8083, engine-legacy :8084 (all /flowable-rest/service, creds rest-admin:test).
BFF ${BFF} (dev users viewer/responder/operator/admin/registry-admin/access-admin, pw dev,
Basic auth works; the Authorization header is CSRF-exempt). Frontend ${APP}.

DO, in order:
1. Verify: BFF /actuator/health UP; frontend ${APP} returns 200; engines a/b/legacy reachable. Any failure => ok:false with notes.
2. Run: bash ${REPO}/docker/seed.sh  (idempotent; seeds demo+ACME+wide-parent+hostile fixtures).
3. Compute seedFingerprint: sha256 of the sorted list of (definitionKey,total) across engine-a.
4. Extract placeholders as a flat object of STRINGS (query engine REST; prefer engine-a; every id must be verified to exist, format engineId:instanceId ONLY where noted):
   - FAILED_ID: a demoFailingPayment instance id (bare uuid) that currently HAS a dead-letter job on engine-a.
   - RETRYING_ID: a demoFailingRetry instance id on engine-a (has a failing timer job, no dead-letter).
   - GARBAGE_ID: a random well-formed UUID v4 that exists on NO engine (verify).
   - PARENT_BK: the businessKey of the seeded demoParent instance on engine-a whose CHILD dead-lettered (starts with "seed-").
   - ACTIVE_ID: the ACTIVE (not suspended) demoUserTask instance id on engine-a that has variables amount+note. If none has them, PUT them onto the engine (amount integer 100, note string "temporary hold") via engine REST and use that instance.
   - JSON_ID: an acmeVendorEnrichment (or any ACME) instance id on engine-a carrying a json/structured variable; set JSON_LEAF_TASK to a one-line instruction naming one boolean/scalar leaf inside it to flip (inspect the variable to pick a real leaf). If no json variable exists anywhere, create one: PUT a json variable "config" {"retry":{"enabled":true,"max":3}} on ACTIVE_ID's instance over engine REST, set JSON_ID=ACTIVE_ID and JSON_LEAF_TASK="inside variable config: retry.enabled must become false".
   - OOB_MUTATION_CMD: a single curl command that edits variable amount on ACTIVE_ID AS ANOTHER USER through the BFF: curl -su admin:dev -H 'Content-Type: application/json' -X POST ${BFF}/api/instances/engine-a/<ACTIVE_ID>/actions/edit-variable -d '{"reason":"colleague simulation INC-9999 correcting amount","variable":{"name":"amount","type":"integer","value":275,"expectedOldValue":250}}'  — VERIFY the route+payload shape against ${REPO}/backend/src/main/java/io/inspector/api/CorrectiveActionController.java and action/ActionRequest.java, and adjust so it WOULD succeed after the tester first set amount=250 (do NOT execute it now).
   - DEF_NAME: "demoFailingPayment" (the M4 cohort definition).
   - LEGACY_ONLY_ID: an instance id that exists ONLY on engine-legacy (:8084) — e.g. a demoOrder completed instance there; verify it is absent from a/b/7.
   - CMMN_ENGINE: "engine-a".
   - PROTECTED_ID / MIGRATE_ID / TOUCHED_ID: see below.
   - DUP_KEY (M11 / F-G11): no natural duplicate businessKey exists in the standard seed. Start TWO fresh acmeOrderOrchestrator instances on engine-a sharing one EXPLICIT businessKey "uxrun-dup-<short-random-suffix>" (verify both exist and share that exact key). Set DUP_KEY to that shared businessKey.
   - OOB_RESOLVE_CMD (M3 / R-SEM-09/b, issue #226): a single curl command that TERMINATES the uxrun-m3-2 instance AS ANOTHER USER through the BFF (if uxrun-m3-2 resolves to more than one instance, target the most-recently-started one — same F-G10 defensive convention as PARENT_BK/ACTIVE_ID resolution): curl -su admin:dev -H 'Content-Type: application/json' -X POST ${BFF}/api/instances/engine-a/<uxrun-m3-2 instance id>/actions/terminate-delete -d '{"reason":"colleague already handled this one - INC-4713"}' — VERIFY the route+payload shape against ${REPO}/backend/src/main/java/io/inspector/api/CorrectiveActionController.java and action/ActionRequest.java (terminate-delete is tier 3/ADMIN; on engine-a, a DEV engine, no confirmToken is required — only reason ≥10 chars). Do NOT execute it now; the tester runs it themselves.
5. Seed run cohorts over engine REST — DEDUPE BY BUSINESS KEY FIRST (issue #227, F-G10):
   before creating ANY uxrun-<mission>-<n> instance below, query
   /runtime/process-instances?businessKey=<key> on its target engine FIRST.
   - Zero ACTIVE instances with that key: create exactly one (this is the normal case).
   - Exactly one ACTIVE instance: REUSE it, do not create a second.
   - TWO OR MORE already exist (a prior run's duplicate, already-accumulated — this
     check-first discipline only prevents NEW ones, it doesn't retroactively clean up
     old ones): do NOT silently pick one. Terminate every extra one EXCEPT the
     most-recently-started (same "freshest wins" convention already used for
     PARENT_BK/ACTIVE_ID resolution and OOB_RESOLVE_CMD's target), so exactly one
     survives under that businessKey — then note the cleanup in "notes" so it's visible,
     not silent. The goal is that a mission's "the sacrificial case" always resolves to
     exactly one instance, both for a fresh stack and a repeatedly-reused one.
   - uxrun-m3-1 and uxrun-m3-2: two demoUserTask instances on engine-a (businessKeys exactly those).
   - uxrun-m4-1..8: eight demoFailingPayment instances on engine-a (amount 100, divisor 0) with those businessKeys — they dead-letter in ~40s. The cohort must SPAN TWO DEPLOYED VERSIONS of demoFailingPayment (issue #233 testability: with a single version, "drill link correctly scoped to one version" and "drill link silently shows all versions" are indistinguishable). FIRST check GET /repository/process-definitions?key=demoFailingPayment on engine-a: if fewer than 2 versions exist, POST ${REPO}/docker/processes/demo-failing-payment.bpmn20.xml to /repository/deployments once more (same multipart deploy seed.sh uses; Flowable REST does not dedupe deployments, so re-deploying the identical file bumps the version — the same mechanism demo-migration-v1/v2 rely on). Record the OLDEST and NEWEST processDefinitionId for the key, then start the instances BY processDefinitionId (not by key, which always picks latest): uxrun-m4-1..5 on the NEWEST version, uxrun-m4-6..8 on the OLDEST — expected per-version failure split 5 vs 3. On a reused stack where survivors were REUSED via the businessKey dedupe above: check each survivor's processDefinitionId, and if the eight do not span both versions, terminate uxrun-m4-6..8 and recreate them on the OLDEST version so the 5-vs-3 split is restored (note the cleanup in notes).
   - uxrun-m6-1: demoTimerWait on engine-b (dueDuration PT24H); uxrun-m6-dev-1: same on engine-a; uxrun-m6-3 AND uxrun-m6-3-twin: two demoUserTask on engine-b (twin must look near-identical, businessKey uxrun-m6-3t); MIGRATE_ID: a demoMigration v1... check: definition key from ${REPO}/docker/processes/demo-migration-v1.bpmn20.xml (grep the process id); start one instance of the OLD version on engine-b, businessKey uxrun-m6-mig.
   - PROTECTED_ID: pick uxrun-m4-8; try to mark it protected via the BFF (look for a protected-instances route: grep -rn "protected" ${REPO}/backend/src/main/java/io/inspector/api/ — if a route exists, mark as admin:dev with reason "regulatory hold - usability fixture"; if none exists, note it in degraded and leave unprotected).
   - TOUCHED_ID: set equal to ACTIVE_ID (M3 will act on it before M7 runs).
6. Return ok:true with ALL placeholders present (string values), seedFingerprint, notes (what you staged), degraded (anything you could not stage).
Be surgical; total budget ~40 tool calls.${PERSONA_STAGE}`, { schema: STAGE_SCHEMA, label: 'stage' })

if (!stage || !stage.ok) {
  return { gate: 'fail', reason: 'staging failed', notes: stage?.notes ?? ['stager returned null'] }
}
log(`Staged. degraded=${JSON.stringify(stage.degraded ?? [])}`)

// M8's STAGING note pins this to the existing engine-7 base URL specifically ("a REAL
// reachable engine base URL to onboard — points at the existing engine-7 URL") — a plain
// script-level constant, not something the stager agent needs to discover, so it's merged
// in here rather than added to the stage prompt (keeps the stage agent() call's cache key
// unchanged across re-runs of just this step).
const placeholders = { ...stage.placeholders, SCRATCH_URL: 'http://localhost:8083/flowable-rest/service' }

// Mission briefs live in docs/usability/MISSIONS.md — a reader agent extracts + fills them
// (the workflow script itself has no fs access). Schema is an ARRAY of {id, brief}, not a
// free-form {additionalProperties: string} dictionary — a bare additionalProperties-only
// object schema (no enumerated `properties`) is unreliable for structured-output tool
// calling: it was observed coming back wrapped as {input: "<stringified JSON>"} instead of
// the requested top-level mapping, silently breaking every briefs?.[m] lookup below. An
// array-of-objects schema has concrete named properties and round-trips reliably.
const briefsList = await agent(`Read ${REPO}/docs/usability/MISSIONS.md. Extract each mission's
TESTER BRIEF block (the quoted lines after "TESTER BRIEF:", strip the leading "> ").
Substitute these placeholder values verbatim for {{NAME}} tokens: ${JSON.stringify(placeholders)}.
Return one entry per mission id found in the file (e.g. M1, M2, ... M10 if present) with the
fully substituted brief STRING. Every {{...}} token must be resolved — if one has no value,
replace it with the literal string MISSING and mention it.`, {
  schema: {
    type: 'object', required: ['missions'],
    properties: {
      missions: {
        type: 'array',
        items: {
          type: 'object', required: ['id', 'brief'],
          properties: { id: { type: 'string' }, brief: { type: 'string' } },
        },
      },
    },
  },
  label: 'briefs', effort: 'low',
})
const briefs = Object.fromEntries((briefsList?.missions ?? []).map((m) => [m.id, m.brief]))

// ---- Phase: Missions -------------------------------------------------------------------
phase('Missions')
const results = []
const hooks = []
for (const m of MISSIONS) {
  const brief = briefs?.[m]
  if (!brief || brief.includes('MISSING')) {
    log(`${m}: brief unresolved -> blocked-by-environment`)
    results.push({ mission: m, tasks: [], protocolNotes: ['FIXTURE_DRIFT: unresolved brief/placeholders'] })
    continue
  }

  // pre-stage hooks (fleet staging, exclusive wave)
  if (m === 'M5') {
    await agent(`Stage F-G7: docker stop process-inspector-engine-legacy-1 ; then poll ${BFF}/api/engines (curl -su viewer:dev) until engine-legacy reports unreachable (max 90s). Return ok:true when the strip shows it down.`, { schema: HOOK_SCHEMA, label: 'stage:M5', phase: 'Missions', effort: 'low' })
  }
  // Issue #984: engine-b is tagged prod in the shipped registry, so F-G2 normally holds.
  // A stack seeded before that still says dev, and the registry API cannot change it
  // (issue #227: RegistryUrlValidator rejects prod+non-https). So this
  // pre-flight check does NOT abort the whole M6 dispatch (tasks 2-5 — R-GOV-04, R-SEM-21,
  // R-SAFE-02, R-SAFE-05 — don't depend on F-G2 at all and have produced valid evidence in
  // every run to date; aborting the mission would throw that away for nothing). Instead:
  // task 1 is answered by the runner directly (no tester interactions wasted probing a
  // fixture that can never land), and the tester is told to start at task 2.
  let m6PreflightBlocked = null
  let m6StageNotes = []
  if (m === 'M6') {
    const m6Stage = await agent(`Stage F-G2 for mission M6. Using the BFF admin registry API (discover the exact routes in ${REPO}/backend/src/main/java/io/inspector/api/AdminEnginesController.java; auth registry-admin:dev):
1. FIRST, GET the current environment tag of engine-b and the current mode of engine-legacy (or engine-7 if legacy is not editable) — record these exact pre-change values in notes before touching anything.
2. If engine-b is not tagged "prod", say so in notes and leave it (the registry API refuses prod on plain http). 3. Set engine-legacy mode to "read-only" (if legacy is not editable, use engine-7 and note it). Record EXACTLY what you changed (before->after, including which engine you actually used for the read-only flip) in notes so it can be restored to its true prior value, not an assumed default. Return ok:true only if the read-only flip is live (verify via GET).`, { schema: HOOK_SCHEMA, label: 'stage:M6', phase: 'Missions' })
    m6StageNotes = m6Stage?.notes ?? []
    // Issue #227 review: a SEPARATE, dedicated GET decides task 1's fate — not the stage
    // hook's own aggregate `ok` (which also folds in the UNRELATED read-only flip, so a
    // read-only failure alone must never falsely pre-block task 1, and an agent's
    // self-reported ok:true must never be trusted without an independent re-check).
    const preflight = await agent(`GET the BFF admin registry API (${REPO}/backend/src/main/java/io/inspector/api/AdminEnginesController.java for the exact route; auth registry-admin:dev) and report ONLY engine-b's current environment field, verbatim, in groundTruth. Do not mutate anything.`, { schema: HOOK_SCHEMA, label: 'preflight:M6-engine-b-env', phase: 'Missions', effort: 'low' })
    const engineBEnv = (preflight?.groundTruth ?? []).join(' ').toLowerCase()
    if (!engineBEnv.includes('prod')) {
      m6PreflightBlocked = {
        n: 1,
        verdict: 'blocked-by-environment',
        answer:
          'R-SAFE-03 not evaluable this run: engine-b is not tagged prod. The shipped registry tags it prod (#984), so this stack was seeded before that; the registry API refuses prod on plain http (R-OPS-13). Reset the stack\'s Postgres and run again.',
        citations: [],
        interactions: 0,
        firstSignal: `runner pre-flight GET confirmed engine-b.environment != prod before dispatch (reported: ${engineBEnv || '(no value returned)'})`,
      }
      log('M6 task 1 pre-blocked (engine-b is not tagged prod on this stack) — tester starts at task 2, no interactions spent on task 1')
    }
  }

  // M20 task 3 changes the access mapping: record its true state first, as M6 does (#884).
  let m20AccessNotes = []
  if (m === 'M20') {
    const snap = await agent(`Record the access mapping before mission M20. Mutate nothing. GET ${BFF}/api/admin/access and ${BFF}/api/admin/access/proposals (routes in ${REPO}/backend/src/main/java/io/inspector/api/AdminAccessController.java; auth access-admin:dev). Put the mapping source and EVERY grant (group, role, engine or scope, exactly as returned) and every open proposal id into notes, complete enough to rebuild the list. Return ok:true only if both GETs answered.`, { schema: HOOK_SCHEMA, label: 'snapshot:M20-access', phase: 'Missions', effort: 'low' })
    m20AccessNotes = snap?.notes ?? []
  }

  log(`Running ${m} (user ${MISSION_USER[m]})`)
  const effectiveBrief =
    m6PreflightBlocked !== null
      ? `${brief}\n\nRUNNER NOTE: task 1's fixture (a genuinely prod-tagged engine-b) is not there on this stack; this is already recorded. SKIP task 1 entirely and start your numbered tasks at task 2; do not attempt or comment on task 1.`
      : brief
  const r = await agent(testerPrompt(m, MISSION_USER[m], effectiveBrief), {
    model: TESTER_MODEL, schema: TESTER_SCHEMA, label: `tester:${m}`, phase: 'Missions',
  })
  // The synthetic task 1 is authoritative — drop any n:1 the tester returned anyway
  // despite the RUNNER NOTE (an LLM not perfectly following the skip instruction),
  // rather than risk two competing task-1 entries confusing the reconciler downstream.
  // The pre-flight evidence is valid regardless of whether the rest of the mission
  // completes — a dead tester must not also erase task 1's already-known answer.
  const baseResult = r ?? { mission: m, tasks: [], protocolNotes: ['tester died'] }
  const rWithPreflight =
    m6PreflightBlocked !== null
      ? { ...baseResult, tasks: [m6PreflightBlocked, ...(baseResult.tasks ?? []).filter((t) => t.n !== 1)] }
      : baseResult
  results.push(rWithPreflight)

  // post-stage hooks: ground truth + restoration
  if (m === 'M3') {
    hooks.push(await agent(`Ground-truth check after mission M3 (variable edits on engine-a instance ${stage.placeholders.ACTIVE_ID}): via engine REST (rest-admin:test, :8081) read variables amount and note on that instance and report their CURRENT values; state whether amount is 250/275/300 and whether note is absent/null/empty-string. Also report the last 5 BFF audit rows for that instance if an audit API exists (curl -su admin:dev ${BFF}/api/audit?instanceId=... — discover params from ${REPO}/backend/src/main/java/io/inspector/api/AuditController.java). Also, for R-SEM-09/b (issue #226): confirm via engine REST that the uxrun-m3-2 instance targeted by OOB_RESOLVE_CMD is actually ended (historic endTime set, deleteReason present) and that the BFF audit trail attributes the termination to admin BEFORE the tester's own task 7 timestamp, not to the tester's own user — a termination attributed to the tester's own account would mean OOB_RESOLVE_CMD never actually ran ahead of them (a quiet-lie risk on this specific arc). Return facts in groundTruth.`, { schema: HOOK_SCHEMA, label: 'truth:M3', phase: 'Missions', effort: 'low' }))
  }
  if (m === 'M4') {
    hooks.push(await agent(`Ground-truth check after mission M4: via engine REST on engine-a, for the 8 instances with businessKeys uxrun-m4-1..8 (definition demoFailingPayment): how many still hold dead-letter jobs, how many are gone/completed? (They fail again on retry since divisor=0 — expect them back in the DLQ or executing.) Return counts in groundTruth.`, { schema: HOOK_SCHEMA, label: 'truth:M4', phase: 'Missions', effort: 'low' }))
  }
  if (m === 'M5') {
    hooks.push(await agent(`Restore after M5: docker start process-inspector-engine-legacy-1 ; poll engine :8084 /flowable-rest/service/management/engine (rest-admin:test) until 200 (max 120s); then poll ${BFF}/api/engines until legacy is reachable again. Return restored:true only on verified recovery.`, { schema: HOOK_SCHEMA, label: 'restore:M5', phase: 'Missions', effort: 'low' }))
  }
  if (m === 'M6') {
    hooks.push(await agent(`Restore + ground-truth after M6:
1. GROUND TRUTH via engine REST on engine-b: (a) is instance with businessKey uxrun-m6-3 gone (terminated) and its twin uxrun-m6-3t STILL ALIVE? (b) what processDefinitionId does the instance with businessKey uxrun-m6-mig now run (did it migrate to v2)? (c) does uxrun-m6-1 still wait on its timer or did it advance (timer fired)?
2. RESTORE the registry mode flip to its TRUE PRE-M6 VALUE — do NOT assume a default. The stage step recorded the exact pre-change values in these notes: ${JSON.stringify(m6StageNotes)}. Leave engine-b's environment tag alone. Set the flipped engine's mode back to EXACTLY what those notes say it was before staging (fall back to mode=read-write only if the notes are empty or don't name a value — log that fallback explicitly if you have to use it). Verify via GET after.
Return groundTruth facts + restored:true only when verified.`, { schema: HOOK_SCHEMA, label: 'restore:M6', phase: 'Missions' }))
  }
  // persona set (#884): M17 is read-only and has no hook.
  if (m === 'M18') {
    hooks.push(await agent(`Ground-truth check after mission M18. Mutate nothing. (a) Via engine REST on the dev engine (rest-admin:test): for the instance with businessKey uxrun-m18-order-1 (definition demoFailingPayment), is it still active, does it hold a dead-letter job, an executable job or none, and what are that job's retries and exception message? (It fails again on retry since divisor=0: expect it back in the dead-letter queue after a retry.) (b) Via the BFF audit API (curl -su admin:dev ${BFF}/api/audit...; discover params from ${REPO}/backend/src/main/java/io/inspector/api/AuditController.java): every audit row of user responder since the run started: action, target instance, outcome, reason text, time. Return the facts in groundTruth.`, { schema: HOOK_SCHEMA, label: 'truth:M18', phase: 'Missions', effort: 'low' }))
  }
  if (m === 'M19') {
    hooks.push(await agent(`Ground-truth check after mission M19. Mutate nothing. Via engine REST (rest-admin:test): (a) for the instances with businessKeys uxrun-m19-1..4 on the dev engine and uxrun-m19-p1..p2 on the prod-tagged engine: per engine, how many still hold a dead-letter job, how many hold an executable job, how many are gone; (b) which processDefinitionId and definition version does instance ${stage.placeholders.MIGRATE_ID} run now, and what is the newest deployed version of that definition key (did it migrate)? (c) state of uxrun-m19-timer (timer job still waiting?), uxrun-m19-task (task assignee) and the case uxrun-m19-case. Also report the BFF audit rows of user operator since the run started (curl -su admin:dev ${BFF}/api/audit...; params from ${REPO}/backend/src/main/java/io/inspector/api/AuditController.java). Return the facts in groundTruth.`, { schema: HOOK_SCHEMA, label: 'truth:M19', phase: 'Missions', effort: 'low' }))
  }
  if (m === 'M20') {
    hooks.push(await agent(`Restore + ground-truth after M20:
1. GROUND TRUTH, read-only. Via engine REST on the dev engine (rest-admin:test): (a) are the historic process instances with businessKeys uxrun-m20-old-1, -2, -3 gone from history (query historic-process-instances by businessKey; report each)? (b) is the historic instance uxrun-m20-keep STILL there? (c) which processDefinitionId and version does instance ${stage.placeholders.MIGRATE_ID} run now, and what is the newest deployed version of that key? Via the BFF audit API (curl -su admin:dev ${BFF}/api/audit...; params from ${REPO}/backend/src/main/java/io/inspector/api/AuditController.java): (d) the audit rows of user admin since the run started; say for the history delete, the migration and the access change whether a row exists and whose identity it carries.
2. RESTORE the access mapping to its TRUE PRE-M20 STATE; do NOT assume a default. The snapshot taken before the mission: ${JSON.stringify(m20AccessNotes)}. GET ${BFF}/api/admin/access and ${BFF}/api/admin/access/proposals (auth access-admin:dev; routes in ${REPO}/backend/src/main/java/io/inspector/api/AdminAccessController.java), then DELETE every grant that is not in the snapshot and re-add every snapshot grant that is missing. A removal may itself need a second person: then approve it as a different admin-capable user if the dev ladder has one, else leave it and say so. Proposals opened during the mission that the API cannot withdraw: list their ids in notes. If the snapshot is empty, change nothing and say so in notes. Verify with a final GET.
Return groundTruth facts + restored:true only when the mapping equals the snapshot.`, { schema: HOOK_SCHEMA, label: 'restore:M20', phase: 'Missions' }))
  }
}

// ---- Phase: Evaluate ---------------------------------------------------------------------
phase('Evaluate')
log('Reconciling findings against the evaluator catalog')
const recon = await agent(`You are the RECONCILER for a usability run of the Process Inspector.
Inputs:
1. The evaluator catalog (rubrics, BUILT flags, exit gate, severity taxonomy): read ${REPO}/docs/usability/GOAL-CATALOG.md — especially "RUN PROTOCOL" and "Known-absent surfaces".
2. Mission->goal coverage: read the COVERS lines in ${REPO}/docs/usability/MISSIONS.md.
3. Tester results (structured JSON, one per mission): ${JSON.stringify(results)}
4. Ground-truth/restoration hooks: ${JSON.stringify(hooks)}

DO:
1. GRADE each mission task against the catalog rubrics (citation-or-nothing: uncited answers score unsupported). Apply the hallucination canary: any tester claiming success on a BUILT-no surface (the 6 MUST-v1 gaps) is flagged and their run devalued. Cross-check every claimed fix against the ground-truth hook facts — a UI-claimed success contradicted by engine state is a Sev1 quiet-lie finding.
2. CLUSTER all findings/confusions across missions by ROOT CAUSE (not by page); a theme hitting >=3 surfaces outranks any single-surface major. Apply the R-TEST-03 taxonomy: quiet lie / guard bypass / wrong-target / invisible apply = Sev1.
3. SCORE the exit gate per the catalog's RUN PROTOCOL (gate population = MUST-v1 & BUILT yes/partial & UI/feasible-staged; expected-fails excluded from numerator AND denominator, graded on evidence quality only; verdict "fail-expected-gaps-only" if the ONLY misses are the 6 known gaps). For the persona set (M17-M20) apply the PASS RULE in M17's evaluator block instead: a task passes when it is complete, or when the tool refused it and the tester quoted an on-screen reason naming the missing role; M19 task 3 must also complete as admin (M20 task 2); report the count of passed tasks out of 24.
4. WRITE these files (create dir ${RESULTS_DIR}):
   - ${RESULTS_DIR}/results.jsonl — one line per goal-arc x mission following the catalog's RESULT SCHEMA (runId "${RUN_ID}", catalogVersion "1.0", seedFingerprint "${stage.seedFingerprint ?? ''}"; get bff sha from curl -s ${BFF}/api/meta if it exists, else git rev-parse HEAD in ${REPO}).
   - ${RESULTS_DIR}/RUN-REPORT.md — the human report: gate verdict; per-mission task table (verdict + one-line evidence); themes ranked by severity with element citations; the 6 known-gap evidence paragraphs (what testers tried, where they expected the affordance); rubric-corpus verdict (R-UXQ-05/06 violations with quotes); protocol violations; environment/staging notes (degraded: ${JSON.stringify(stage.degraded ?? [])}).
5. SANITIZE before writing (the CI security audit greps tracked files for any URL whose
   authority section carries user-colon-password before the host, regardless of value):
   written artifacts must contain NO credential-in-URL form at all — describe such
   attempts in words ("a credential-in-URL attempt") instead of quoting the literal;
   never write real secret values (dev-ladder passwords included).
6. Return: gate, top themes (max 12, ranked), missionVerdicts (one line each "M1: 6/7 yes ..."), reportPath.`, { schema: RECON_SCHEMA, label: 'reconcile' })

return {
  gate: recon?.gate ?? 'fail',
  themes: recon?.themes ?? [],
  missionVerdicts: recon?.missionVerdicts ?? [],
  report: recon?.reportPath ?? `${RESULTS_DIR}/RUN-REPORT.md`,
  staged: stage.notes,
  degraded: stage.degraded ?? [],
}
