# Instance Migration — design (v0.6, P0-spiked + panel-RE-LOCKED; §14 named-findings taxonomy ✅ BUILT, issues #349/#355; §14.11 token-loss blocker ✅ BUILT)

> Status: **P0 spike DONE + panel RE-LOCK DONE (2026-07-09) — ready for P1** (see the ✅ callout +
> "P0 RE-LOCK DECISIONS" below). Was: **design draft**, reviewed by a 4-voice expert panel (Flowable-REST honesty,
> corrective-actions safety, operator-UX/product, and Gemini 2.5). Not yet merged into the
> lockstep docs. When the build is authorized this becomes the authoritative source for the
> migration feature and the SPEC §5 / ARCH §5 / IMPLEMENTATION-PLAN §474-480 edits land in the
> same change (spec-sync). Mirrors the doc-per-feature convention of `REGISTRY-CRUD.md` /
> `CMMN-SCOPE-PHASE-0.md`.

Feature: **migrate a running process instance to another deployed version of the SAME process
definition key** (SPEC §5 tier-3 "Migrate instance"). Move instances wedged on a bad-deploy
version *forward* without terminate+restart — which severs token position and history continuity.

---

## ✅ P0 SPIKE + PANEL RE-LOCK (2026-07-09) — decided, ready for P1
The P0 wire-shape spike ran live against **6.3.1 (engine-legacy :8084), 6.8.0 (engine-a :8081),
7.1.0 (engine-7 :8083)**, deploying a two-version `demoMigration` fixture and cross-checking every
finding against the extracted `flowable-rest` / `flowable-engine` bytecode (not curl alone). It
**invalidated the feature's marquee premise**; a 5-seat panel (Flowable-REST honesty,
corrective-actions safety, operator-UX/product, Gemini adversarial, + adversarial closer) then
**re-locked the design — see "P0 RE-LOCK DECISIONS" below.** Two decisive findings (full detail +
evidence in §2):

> ⚠️ **2026-12-25 (#967/#968):** finding 1 holds through 7.2.0 only. Flowable **8.0.0** has
> `POST /runtime/process-instances/{id}/validate-migration` (§2.1). On 8.0+ the pre-check asks it
> and shows its messages as advice (§2.2); everything below is unchanged for 6.5 to 7.2.

1. **There is NO migration *validate* endpoint in the Flowable REST API — on ANY version.**
   `ProcessInstanceResource` exposes exactly one migration method,
   `migrateProcessInstance(id, documentJson) → void` (execute). The engine's
   `ProcessMigrationService.validateMigrationOfProcessInstance(...)` — which returns *precisely* the
   `{ migrationValid, validationMessages:[String] }` shape this design predicted — lives **only in
   the Java API and is never surfaced over REST**. We are REST-only by iron rule. **Therefore the
   "preview is a *real engine call*" claim (§0) and the "Flowable checked this migration" banner
   (§0, §5, SPEC §5) are NOT achievable.** Every engine is, in this doc's own words, a
   "validate-gap engine" — the validate-gap path (§5) is now the *only* path, not the exception.
2. **The migration-document field is `activityMappings`, NOT `activityMigrationMappings`.** The doc
   (and §2 below, pre-spike) had it backwards; `activityMigrationMappings` is the engine builder's
   internal method name. The JSON converter reads `activityMappings`. The execute path itself is
   solid (200 on 6.8/7.1; token confirmed moved v1→v2) — only the *preview/banner* premise breaks.

---

## P0 RE-LOCK DECISIONS (2026-07-09 panel — supersede the pre-spike sections below)
The panel was **unanimous on Option A** and hardened it. These decisions govern P1; the older
§0/§3/§5/§6/§8 text is preserved with inline `⚠️ P0:` markers where superseded.

**Core decision — the "preview" is a BFF *static auto-map check*, an honest estimate, NOT an engine
validation.** The engine is the ground truth only at execute; there is no REST validator to call
(up to 7.2; on 8.0+ the engine's validator adds advisory messages to the same estimate, §2.2).

1. **Diff scope = the instance's currently-ACTIVE activity IDs** (from `listExecutions`, exactly as
   change-state reads active activities), diffed against the **target** model — *not* the full
   source-model activity set. The engine only requires mappings for token-holding activities; a
   full-model diff false-flags renamed-but-inactive nodes and adds nothing.
2. **Type-aware + nesting-path-aware, deliberately shallow.** Beyond ID equality the diff compares
   each active node's **type** and **nesting path**. It emits a LOUD, distinct warning (not an
   "unmapped" flag) on the **same-ID / changed-TYPE** case (v1 `step2` userTask → v2 `step2`
   serviceTask): auto-map accepts it, the engine returns **200**, yet the token lands on different
   behavior with no error anywhere — the one *silent-corruption* path both the BFF and the engine
   would otherwise pass. **Honest floor:** active-scoped + type-aware + nesting-aware is the minimum
   sound estimate; a bare ID-set diff is unsound. **Ceiling:** never reimplement the engine's
   migration rules (they vary 6.5→7.x) — stay shallow and labelled.
3. **Advisory-only — the estimate relaxes NO tier-3 rail.** ADMIN floor unconditional every env,
   reason ≥10, typed `MIGRATE` on prod, IRREVERSIBLE badge — identical whether the preview was
   green, red, or never run. A green estimate shortcuts nothing. (This is the single most important
   safety control: it prevents the estimate from silently becoming a gate.)
4. **§5 compare-and-set replaces `validationDigest` with `activityStateDigest`.** Execute
   re-asserts, server-fresh, immediately before the one migrate call: (a) runtime
   `processDefinitionId` == the previewed `fromProcessDefinitionId`, AND (b) `activityStateDigest` =
   hash of the **sorted multiset of `(activityId, executionCount)`** of active executions == the
   digest the preview was computed against. Divergence ⇒ **409 "instance moved since preview —
   re-preview."** (Multiset, not a plain id-set: token multiplicity is under CAS too.)
5. **Execute accepts SEMANTIC inputs only** — `{ target, operatorOverrides[], reason, confirmToken }`
   — **never a client-baked migration document.** The BFF recomputes the static diff server-fresh
   and *rebuilds* the `activityMappings` wire body itself. This binds "what the operator was shown"
   to "what is sent" (TOCTOU defense); a crafted/edited client body can't diverge from the approved
   preview. The preview endpoint sits at the **same ADMIN floor + interactive bulkhead** as execute
   (it reads two models — never a lower-RBAC recon/amplification route).
6. **Audit `migrate-instance/v2` payload** (versioned now so batch slots in later; v1 → v2 per
   §14.8): `engineValidated=false`
   (constant honesty marker), `fromProcessDefinitionId` (pinned), `toProcessDefinitionId` (resolved
   concrete id, pinned) + key/version, `activityMappings` (verbatim sent), `bffAutoMapped` /
   `bffMappedByOverride` (what the operator was shown, labelled estimate), `bffFindings` (the typed
   §14 findings — `code`/`severity`/`activityId`/`detail`) + `taxonomyVersion`,
   `activityStateDigest` +
   `activeActivities`, `childExecutionCount`, `endpoint`, `restBody`, `reversibility="IRREVERSIBLE"`.
   **Closes:** *ok* → record the **observed post-migrate `processDefinitionId`** (prove
   the move landed; don't infer from the void 200); *failed* → the **verbatim** engine error
   (32 KiB cap), `engineSucceeded=false`; *unknown* (post-dispatch timeout) → Verify-now, **never
   auto-retried** (migrate is non-idempotent, has no idempotency key).
7. **Verify-now for `unknown`** = re-`GET` the runtime instance and compare `processDefinitionId`:
   `==to` → applied (reconcile `unknown→ok`); `==from` **and** `activityStateDigest` unchanged → not
   applied (reconcile `unknown→failed`, safe; operator may re-issue as a fresh migrate); ended/gone
   → fall back to the **historic** instance's `processDefinitionId`. Reconcile is an audit *close*,
   never a re-dispatch.
8. **Capability gating collapses to two states.** DELETE the separate "validate-resource" probe
   (§3 rail 2, §5 Panel B) — it would 404 on every engine, forever; a flag for a universally-absent
   feature is itself dishonest. The `migration` cap (≥6.5) gates **execute**; pre-6.5 (6.3.1
   confirmed no `/migrate` route) → greyed with reason (ProblemDetail, never a dead 404 passthrough).
   **No engine ever earns an "engine checked" badge** (⚠️ superseded for 8.0+ by §2.2: the banner
   there says the engine's validator was asked, and still calls both checks advice) — one uniform
   "Inspector estimate" banner for every migration-capable engine (the pre-spike three-state "checked / UNCHECKED / off" model is
   dead).
9. **Definition-versions on-ramp ships in slice-1 regardless** — read-only, count-only Stage-0
   ("37 running on v3 · latest v5"). Standalone diagnostic value (answers "how bad, how many, which
   version" in a bad-deploy incident) and zero mutation surface; de-risks the feature by landing
   value early.
10. **Execute-time backstop (the two-phase engine-as-validator, kept as backstop not primary).**
    When the engine rejects a case the BFF estimate couldn't see, surface the **verbatim** error,
    highlight the named activity in the mapping table, state **"nothing was migrated — the engine
    rolls back the whole document atomically,"** and let the operator map + retry. The pre-flight
    estimate front-loads the common renamed-activity case; the engine's own rejection catches the
    rest — best of both, no serial-reveal-only loop.

**Acknowledged residual limits (RUNBOOK + banner must disclose, cannot be fixed over REST):**
semantic divergence the BFF structurally *cannot* see — a stable-ID activity whose service-task
code / form / required-variables / integration changed migrates 200-OK but may break downstream;
re-subscribed timer/message/signal boundary events reset (a 3h-elapsed 24h timer restarts at 24h);
call-activity children are not migrated; variables are retained untransformed. These are inherent
to REST-only migration and are precisely why the banner never claims success.

**Panel decisions resolved:** Q3 → **moot** (nothing to cache — no engine validate). Q6 → keep an
**explicit "Check mapping" click**, but it computes a BFF model-diff, not an engine digest.
Validate-gap policy → **collapsed** (every engine is validate-gap; one honest banner). On-ramp →
**confirmed in slice-1.** New: **A-advisory-only** + **`activityStateDigest`-CAS** +
**server-recompute wire body** + **`engineValidated:false`** (see §12 table).

---

## 0. The marquee property — and its honest limits
> ⚠️ **P0 (2026-07-09) CONTRADICTS THIS SECTION.** The premise below — "Flowable exposes a
> migration validator … migration's preview is a real engine call" — is **false over REST**. The
> validator is Java-API-only (`ProcessMigrationService.validateMigrationOfProcessInstance`), never
> exposed by `flowable-rest` on 6.3/6.8/7.1. See the top-of-doc P0 callout and §2. Text preserved
> for the panel.

Flowable exposes a migration validator: a POST that statically checks a proposed migration
document against the two definitions. So migration's "preview" is a **real engine call**, unlike
change-state's BFF simulation. **But the panel corrected the claim's scope:**

- The validator is a **static mapping check**, NOT a transactional dry-run-and-rollback. It can
  pass mappings that still fail at apply time (script, variable, runtime-data issues).
- Truthful banner copy: **"Flowable checked this migration — the result below is the engine's own
  validation, not our estimate."** NOT "this migration will succeed." (SPEC §5 copy edit.)
- The validate response is **`{ migrationValid: bool, validationMessages: [String] }`** — bare
  free-text strings, NOT structured objects. Any `level`/`activityId` we show is a BFF-parsed
  heuristic and must be labelled as such; the engine string is always preserved verbatim.

## 1. Scope — v2 slice-1 (deliberately narrow; demand-driven)
IN:
- **Single-instance** migrate, ACTIVE running instances only.
- Target = another **deployed version of the same process key** (default: latest).
- Non-skippable server-side **validate → execute**, always live, never cached.
- **Auto-map first, then the mapping editor inside MigrateModal** (#498): flagged activities
  still get a `from→to` target select — a renamed activity is the case auto-map cannot solve
  (panel A, 4-1). The same pairs can be added with **Add to map**. Fan-out (`fromActivityId` +
  `toActivityIds`) and fan-in (`fromActivityIds` + `toActivityId`) are allowed; many-to-many is
  refused with a reason. **Expert** mode shows the `mappings` JSON the next check submits — the
  object `MigrationMapping.form()` re-validates; the BFF still rebuilds `activityMappings`.
  **Reset to generated** restores that JSON from the pairs, and unsaved expert text asks for a
  discard confirm. Preview findings are marked **blocker** / **warning** / **info** in words.
  A token-loss blocker still gets no target select (no mapping can fix it).
- **Dual-canvas click-to-map** (#498, `MappingCanvases.tsx`): a **Diagrams** mode beside
  Table/Expert mounts two read-only bpmn-js viewers (the shared `DiagramCanvas`) — source
  definition left, target right. A click on a flagged source activity / a target activity sets
  the same selection as the pair-list selects (selection sync both ways); **Add to map** adds
  the pair through the same fan rules, and a pair that would make many-to-many is refused on
  the spot with the reason (`tryAddPair`). With a source selected, the target canvas marks
  only that source's targets. Pre-check findings are overlaid on the source canvas — blocker
  ✖ (dotted heavy stroke), warning ! (long dash; an unrecognised severity is marked as a
  warning, like the callouts), mapped ↦ — glyph + label, never hue alone. The selected source
  stays visible on top of its finding outline (selection stroke, heavier width and fill; the
  finding's dash pattern is kept), and adding or removing a pair keeps the operator's pan/zoom
  (a marker-only re-import restores the viewbox instead of fitting the viewport).
  The table stays the keyboard path; the bpmn.io watermark is untouched on both viewers.
- **Definition-versions on-ramp** (cohort visibility): a version list with per-version runtime
  instance counts ("37 running on v3 · latest v5"), the entry point that makes single-instance
  migration a real tool rather than a demo. **Elevated into slice-1** (UX panel).

OUT (later slices, each its own design; resolves IMPLEMENTATION-PLAN §474-475):
- ~~Dual-canvas side-by-side diagram mapping~~ — shipped with #498 (Diagrams mode, above).
- **Batch / by-definition migration** — deferred entirely (see §7).
- Cross-process-key migration (hard 422 in v2).
- Cross-tenant target (hard refuse).
- `newAssignee` remap, `withLocalVariables`/`withProcessVariables`, `processInstanceVariables`,
  `pre/postUpgradeScript` — explicitly OUT; existing variables are retained as-is by the engine
  and NOT transformed (documented limitation, §9).

**Build gate (demand-driven):** do not start the frontend build on spec. The P0 spike is
always safe to do. The BUILD trigger is a concrete recurring incident: *N instances wedged on a
known-bad deploy version where terminate+restart is unacceptable.* (Panel consensus.)

## 2. Flowable wire shape — ✅ SPIKED LIVE 2026-07-09 (facts below supersede the hypothesis)
Method: deployed `demoMigration:1`/`:2` (v2 renames `reviewTask`→`approveTask`) over REST to each
engine, started a v1 instance, probed both verbs independently, and confirmed every path/field
against the extracted `flowable-rest-*.jar` resource classes + `flowable-engine-*.jar` converter.

**Drift matrix (confirmed):**

| Call | 6.3.1 (:8084) | 6.8.0 (:8081/:8082) | 7.1.0 (:8083) |
|------|---------------|---------------------|---------------|
| `POST /runtime/process-instances/{id}/migrate` (execute) | **404 — no endpoint** (capability cliff, pre-6.5) | **200** ✓ token moved v1→v2, `processDefinitionId` advanced | **200** ✓ |
| any validate path (`…/migrate/validate`, `…/migration/validate`, `runtime/process-instance-migration/validate`, by-definition `repository/process-definitions/{id}/migrate/validate`) | 404 | **404 — does not exist** | **500 "No endpoint" — does not exist** |

(7.2.0 and 8.0.0 were measured later: §2.1. 8.0.0 has `…/validate-migration`.)

- **Execute — CONFIRMED:** `POST /runtime/process-instances/{id}/migrate`, body = the migration
  document (raw JSON, parsed by the engine, not a REST DTO), returns **`void`/empty 200**. Bytecode:
  `ProcessInstanceResource.migrateProcessInstance(String id, String documentJson)` — the ONLY
  migration method on the resource. Capability cliff confirmed: 6.3.1 has no such route (404) → the
  `migration` (≥6.5) capability gate correctly refuses pre-6.5 with a ProblemDetail, never a dead
  404 passthrough.
- **Validate — CONFIRMED ABSENT over REST (all versions).** No single-instance and no by-definition
  validate route exists. `flowable-rest` has **zero** migration validate resource; the engine's
  `ProcessMigrationService.validateMigrationOfProcessInstance(...)` (the source of the
  `{migrationValid, validationMessages:[String]}` shape) is **Java-API only**. ⚠️ This is the P0
  finding that pauses the build (top-of-doc callout).
- **Migration-document field is `activityMappings`** (⚠️ **NOT** `activityMigrationMappings` — that
  was backwards; it is the engine builder's internal method name). Verbatim proof from
  `ProcessInstanceMigrationDocumentConverter`: the converter reads `activityMappings` and
  discriminates the three forms by field presence. The rich-DTO instinct was RIGHT — only the
  wrapper key was wrong:
  ```json
  {
    "toProcessDefinitionId": "orderProcess:5:abc",
    "activityMappings": [
      { "fromActivityId": "reviewTask", "toActivityId": "approveTask" },   // one-to-one
      { "fromActivityIds": ["a","b"], "toActivityId": "merged" },          // many-to-one
      { "fromActivityId": "split", "toActivityIds": ["x","y"] }            // one-to-many
    ]
  }
  ```
  Target selector alternatives (converter-confirmed keys):
  `toProcessDefinitionKey` + `toProcessDefinitionVersion` + `toProcessDefinitionTenantId`.
  OUT-of-scope converter keys present but unused by slice-1: per-mapping `newAssignee`,
  `localVariables`; top-level `processInstanceVariables`, `preUpgradeScript`, `postUpgradeScript`,
  `enableActivityMappings`.
- **No validate response to model.** When a mapping is missing, execute fails **at apply time** with
  a precise verbatim engine message — e.g. `"Migration Activity mapping missing for activity
  definition Id:'reviewTask' or its MI Parent"` (HTTP 500 on 6.8/7.1). That apply-time error is the
  only engine-authoritative "validation" available over REST, and it is what a `failed` audit close
  must surface verbatim.
- **6.x↔7.x drift note for ARCH §2.5:** unknown routes differ — 6.8 returns a clean **404**, 7.1
  wraps them as **500 `"No endpoint POST …"`**. Capability probing must treat *both* as "route
  absent"; do not assume 404 is the only "not-supported" signal.

### 2.1 Spike 2026-12-25: `validate-migration` on 7.2.0 and 8.0.0 (#967)
The "absent on all versions" finding above holds through **7.2.0**. Flowable **8.0.0** adds the
route. Measured on dockerized `flowable/flowable-rest:7.2.0` and `:8.0.0` with the
`demoMigration` v1/v2 pair and one instance parked on `reviewTask`; pinned by
`MigrationValidateWireIT`, bodies saved under `backend/src/test/resources/wire/8.0/`.

| `POST /runtime/process-instances/{id}/validate-migration` | 7.2.0 | 8.0.0 |
|---|---|---|
| valid document (explicit `reviewTask`→`approveTask`) | **500** `{"message":"Internal server error","exception":"No endpoint POST …/validate-migration."}` | **200** `{"validationMessages":[]}` |
| missing mapping (`{"toProcessDefinitionId"}` only) | 500, same | **200** `{"validationMessages":["Process instance (id:'…') has a running Activity (id:'reviewTask') that is not mapped for migration (Or its Multi-Instance parent)"]}` |
| mapping to an activity the target lacks | 500, same | **200**, `"Invalid mapping for 'reviewTask' to 'ghost', cannot be found in the process definition with id 'demoMigration'"` |
| unknown target definition id | 500, same | **200**, `"Cannot find the process definition to migrate to, with [id:'nope:1:x']"` |
| unknown instance id | 500, same | **404** `"Could not find a process instance with id '…'."` |
| `{}` or unparsable body | 500, same | **500** (`"Process definition key cannot be null"` / `"Error parsing Process Instance Migration Document"`) |

- **Request body** is the same migration document as execute (`toProcessDefinitionId` or key +
  version, `activityMappings`).
- **Response body has exactly one key, `validationMessages`** (string list). There is **no
  `migrationValid` flag** on the wire: an empty list is the "valid" answer, and a rejected document
  is also a 200. A client must read the list, never the status.
- **Absent on 7.2 is a 500, not a 404** (the 7.x "No endpoint" wrapper, as in the drift note above).
  It cannot be told apart from an engine fault by status, so the call must be gated by version, not
  probed.
- **Side-effect-free:** after every call the instance still had the old `processDefinitionId`, the
  same single active activity and the same task id.
- **No by-definition twin:** `POST /repository/process-definitions/{id}/validate-migration` and
  `…/batch-validate-migration` answer "No endpoint" on 8.0.0. Validation is per instance only.
- **CMMN twin exists on 8.0.0 (noted, not built):**
  `POST /cmmn-api/cmmn-runtime/case-instances/{id}/validate-migration` with `{"toCaseDefinitionId"}`
  answered 200 `{"validationMessages":[]}`; on 7.2.0 it is the same 500 "No endpoint".
- **Known gap in the validator (upstream #4360, not reproduced here):** it can pass a document whose
  migrate then fails when loop characteristics changed. An empty list is advice, not clearance.

### 2.2 Engine-validated pre-check on 8.0+ (#968, built)
- **Capability `migrationValidation`** = engine version ≥ 8.0, derived from the version like the
  other cliffs. It is never probed: on 7.x the absent route answers 500, which would count against
  the engine's circuit breaker.
- **Pre-check only.** When the capability is set, `POST /api/instances/{engineId}/{id}/migrate/preview`
  sends the exact document it shows (`restBody`) to `validate-migration`: read client and read
  timeout, interactive lane, one call, never retried, no audit row (the call changes nothing on the
  engine). The response gains `engineValidated:true` and `engineMessages` (the engine's sentences,
  verbatim; an empty list means it reported nothing).
- **Advisory, like the findings.** The messages never change `executable`, never block and never
  unlock: every rail in §4 is the same with zero or ten messages. An empty list is not a clearance
  (upstream #4360). The modal lists them in their own block under the banner.
- **A validator that does not answer never blocks.** Timeout, 5xx or an open breaker ⇒
  `engineValidated:false`, no `engineMessages` key, and a banner that says the validator did not
  answer and the result is the Inspector's estimate only.
- **Engines below 8.0 are byte-identical to before:** `engineValidated:false`, the old banner, and
  no `engineMessages` key at all (absent, not `[]`, so "no messages" can never be read as a pass).
- **Execute is unchanged.** It does not call the validator; its audit payload keeps
  `engineValidated:false`, which is the truth for that row. The engine's apply-time rejection stays
  the only binding check.

## 3. Guardrails — pre-flight, BFF-side, run for BOTH validate and execute
Mirror `FlowSurgeryService.planChangeState` ORDER exactly:
1. **RBAC** — ADMIN floor on the engine, **unconditional every environment** (tier-3, like
   terminate/delete/suspend-definition in `ActionVerb`; do NOT copy change-state's tier-2
   OPERATOR/ADMIN-on-prod split). Typed-confirm is the prod-only escalation, not a role change.
2. **Capability** — probe `migration` AND the validate resource **separately**. See §5 for the
   validate-gap policy.
3. **Writable engine** — enabled + not READ_ONLY (R-GOV-04).
4. **Protection** — a SEPARATE fail-closed gate (not folded into RBAC): traps
   `AuditUnavailableException` when the protection/audit Postgres is unreadable (R-AUD-01) and
   surfaces the protection reason into the audit message. Keep it even when the ADMIN floor makes
   it look moot.
5. **Instance restated server-fresh** — must be running (404 if ended) and NOT suspended (409
   "activate first", reuse change-state copy). Multi-instance activities are **NOT** refused
   (unlike change-state) — let the validator speak; MI renames need the richer mapping forms.
6. **Target resolved** — same key, deployed, ≠ current version (409 no-op unless forced); cross-key
   422; cross-tenant refused. Resolve version → concrete `toProcessDefinitionId` and **pin it**.
7. **Call-activity children** — count child/called executions; blast-radius copy must state they
   are **NOT migrated** (they keep their own definition). Never imply the sub-process moved.
8. **Dangerous-set re-auth — EXECUTE ONLY (issue #295, IDP-SECURITY.md §5, R-SAFE-07).** Migrate is
   tier-3 by spec (§0), so a stale OIDC session must re-authenticate before it can execute — same
   protocol as terminate/delete/suspend-definition. `MIGRATE` is not (and cannot be) an `ActionVerb`,
   so `CorrectiveActionService`'s `verb.tier() >= 3` branch never reaches it; `MigrationService`
   calls `reauth.enforce(auth)` itself, in `execute()`, right after `plan()` returns (steps 1–7
   above have all run) and BEFORE the §5 compare-and-set / reason / typed-confirm rails below — a
   stale operator is challenged at verb intent, never after typing the confirm token. This was
   found MISSING entirely in the initial S1/S2 build (spec said tier-3, no gate existed, no
   documented exemption) — landed after the fact, not part of the original P0 design. **Deliberately
   NOT on `preview()`**: it is read-only and shares `plan()` with execute, so gating `plan()` itself
   would gate preview too, fighting the `/api/me` reauth-hint protocol the SPA pre-empts with at
   modal open.

## 4. Corrective-actions rails — every one
- **Audit**: `beginPending` AFTER the server-fresh re-plan, BEFORE the migrate call. Payload
  (`migrate-instance/v2`): `fromDefinitionId`, **resolved** `toProcessDefinitionId` (pinned),
  `endpoint`
  string, `activityMappings`, `validationDigest` (hash of the EXECUTE-TIME re-validation, §5),
  `childExecutionsUnaffected`, `bffFindings` + `taxonomyVersion` (§14.8; the v1 `bffWarnings`
  string list is REPLACED, not kept alongside). Close ok/failed/unknown. (Redaction hook reserved for
  when variable-set lands.)
- **Reason** ≥10 chars, always, every environment.
- **Typed `MIGRATE`** on prod; blast-radius copy states from-version → to-version, instance id,
  and "+N child executions left on their own definition".
- **No auto-retry**: ONE migrate call. Inherit `dispatchAudited`'s `notDispatched()` split —
  pre-dispatch connect failure = `failed` (safe); post-dispatch timeout = `unknown` +
  re-check affordance. Migrate is NON-idempotent; never collapse both into UNKNOWN.
- **Reversibility badge = IRREVERSIBLE**, note: "migrating back is a fresh forward migration to
  the old version, not an undo; work executed under the new version stands."
- **Whitelisted paths** only; no generic proxy.
- **Do-no-harm lane**: validate + migrate on the INTERACTIVE Resilience4j lane (operator waiting);
  validate is a POST but non-mutating — still counts against the interactive bulkhead, never the
  background sampler lane.

## 5. The compare-and-set / banner-honesty rule (panel-critical)
> ⚠️ **P0 RE-LOCK.** There is no engine validate to "re-run server-fresh", so the second bullet
> (re-run the validator, `validationDigest`, "validated at execute time" banner) is unbuildable as
> written. The CAS hardens to **definition-id + token-position re-assert only**. The
> **"validate-gap policy" below is now the UNIVERSAL case**, not the exception: every REST engine is
> validate-gap. Candidate reframe (panel to confirm): the "engine checked this" banner is replaced
> everywhere by the honest **BFF-static-check / "Inspector estimate, not the engine's"** copy.

"Server-fresh re-plan" defends the *definition* only. The real hole: operator validates v3→v5,
but a parallel actor / async job advances the instance to v4 or moves its token between validate
and execute. Mandate:
- Execute re-reads the runtime instance and **asserts** its current `processDefinitionId` still
  equals the `fromDefinitionId` the operator validated (and token position unchanged). If not →
  **409 "instance moved since you validated — re-validate."**
- Execute **re-runs the validator server-fresh**; `validationDigest` = hash of that re-validation.
  If it diverges from what the operator approved (new messages / different auto-map count) →
  **abort with a diff**, never migrate silently under the stale approval. The "engine checked
  this" banner must read **"validated at execute time"** — otherwise the marquee claim is a lie.

**Validate-gap policy (Panel B):** an engine that can migrate but whose version can't
pre-validate is NOT refused. Allow it with the "engine checked this" banner **removed** and
replaced by explicit **"this engine cannot pre-validate — this migrate is UNCHECKED"** + a
heightened confirm. Mirrors change-state's honest "BFF simulation" labelling. (Full refusal is a
defensible do-no-harm alternative; this is a deliberate product call, flagged for sign-off.)

## 6. BFF endpoints (whitelisted, additive)
> ⚠️ **P0 RE-LOCK.** The `/migrate/validate` endpoint below cannot proxy an engine validator (none
> exists over REST). If the panel adopts the BFF-static-check reframe it stays as a BFF-computed
> model-diff (honestly labelled), populated from two `getProcessDefinitionModel` reads — **not** an
> engine round-trip. `engineValidated` is then always `false`; `validationMessages` become
> BFF-authored (still surfaced distinctly from the verbatim engine apply-time error). If the panel
> instead adopts execute-only, this endpoint is dropped entirely. Field shapes below are pending
> that decision.

- `POST /api/instances/{engineId}/{instanceId}/migrate/validate`
  body `{ toDefinitionId? | toDefinitionKey?+toVersion? , activityMappings?[] }`
  → `MigrationValidation { migrationValid, validationMessages:[String] (verbatim),
     parsedMessages:[{level?,activityId?,text}] (BFF heuristic, labelled), engineValidated:bool,
     fromDefinitionId, toProcessDefinitionId, autoMappedCount, flaggedActivities:[], restBody }`
- `POST /api/instances/{engineId}/{instanceId}/migrate/execute`
  body `{ ...target+mappings, reason (≥10), ticketId?, confirmation? }`
  → `ActionResult { auditId, correlationId, outcome, httpStatus, delta }`
  (server-fresh re-plan + re-validate + the §5 compare-and-set assertion before the migrate call.)
- On-ramp read: `GET /api/definitions/{engineId}/{key}/versions` → versions + per-version runtime
  instance counts (count-only queries, Stage-0 discipline).

## 7. Cohort execution strategy (measured 2026-10-22, #493)

The 2026-07 deferral below assumed an unspiked batch wire. Measured on live `flowable-rest`
**6.8.0** (`:8081`) and **7.1.0** (`:8083`), rest-admin, `demoMigration` v1 (`reviewTask`) → v2
(`approveTask`):

| Call | 6.8.0 | 7.1.0 |
|---|---|---|
| `POST repository/process-definitions/{id}/migrate` with `toProcessDefinitionId` + `activityMappings` | **200, empty body.** Moves **every** running instance of that definition. A missing mapping is 500 naming the activity id. `{}` is 500 `Process definition key cannot be null`. | same |
| same body plus `processInstanceIds: [one id]` | **Ignored.** Both seeded instances moved. Jackson drops the unknown field. | same (same document shape; filter not re-tested on 7.1 after 6.8 proved the field is not in the document) |
| `POST …/batch-migrate` with the same document | **200, empty body.** A `processMigration` batch appears on `GET management/batches` (`searchKey` = source id, `searchKey2` = target id, `status` `inProgress` then parts complete). | 404 with Flowable's "no deployed process definition" when the id is unknown, so the route exists. Success body not separately captured. |
| `GET management/batches/{id}/batch-parts` | **200, a JSON array** (not a page). Each part has `scopeId` = process instance id, `status` `success`, `completeTime`. | not re-captured |
| `DELETE management/batches/{id}` on an already-complete batch | **204**, then GET **404**. Cleanup of the record. Cancel-while-running was not measured. | not re-captured |
| `GET runtime/process-instances?processDefinitionId&businessKey=` | exact match narrows `total` | — |
| `businessKeyLike`, `startedAfter`, `startedBefore` | all narrow `total` | — |
| `POST query/process-instances` with `variables: [{name,value,operation:equals}]` | narrows `total` | — |
| `POST query/process-instances` with `businessKey` | **does not narrow** (total unchanged) | — |
| `POST cmmn-api/cmmn-runtime/case-instances/{id}/migrate` | **500** `Cannot find the case to migrate` — route exists | same |
| `POST cmmn-api/cmmn-repository/case-definitions/{id}/migrate`, `batch-migrate`, `migrate-historic-instances` | Spring **404** (no route) | Flowable **404** `no deployed case definition` — route exists |
| `POST cmmn-api/cmmn-history/historic-case-instances/{id}/migrate` | Spring **404** | **500** `Cannot find the historic case instance` — route exists |

**BFF single-case door (#500).** `POST /api/cases/{engineId}/{caseInstanceId}/actions/migrate-case`
is tier 3 / ADMIN, typed **case id** on prod, audit payload `migrate-case/v1`. The pre-check
compares active plan-item **definition** ids (`planItemDefinitionId`, not the instance id or
`elementId`) to the target CMMN model, then sends one
`POST cmmn-runtime/case-instances/{id}/migrate`. By-definition `migrate`, `batch-migrate`,
`migrate-historic-instances`, `batch-migrate-historic-instances`, and historic
`historic-case-instances/{id}/migrate` are 7.x only: on 6.x the BFF returns ProblemDetail
`version-gate` and does not call the engine. The case cohort and the 7.x doors are §7.3.

**Verdict for S4: strategy A.** A filtered cohort cannot be sent to by-definition migrate or
batch-migrate. Execute is one `POST runtime/process-instances/{id}/migrate` per instance, the
call single-instance migrate already uses, with the cohort's prod token being the **count**
rather than each business key. Engine batch stays unused.

### 7.1 Cohort execution through the bulk machinery (#496)
Execution is the bulk verb **`migrate-instance`** — one more verb in the persisted bulk job
(SPEC §7), not a parallel engine. The 50-cap synchronous door (`POST
/api/migration/cohorts/execute`) is **removed**: one execution path for every cohort size, with
the drawer, INTERRUPTED and verify-now it would otherwise lack.

- **Scope = completed analyses (§14.12).** `POST /api/bulk/migrate {analysisIds, reason,
  ticketId?, confirmedCount?}` (ADMIN on every analysis engine). Each analysis pins one engine,
  the source and target definition ids and the shared mapping document; the job's items are its
  **executable set** — an instance whose analysis carries a `BLOCKER_ADVICE` (or that could not be
  read) is never sent. Several analyses may span engines; an instance in two analyses refuses
  `analysis-overlap`. One analysis covers up to **500** running instances (`CohortMigrationService.CAP`);
  a wider cohort is `lowerBound` and refuses `analysis-partial` — narrow the filter. A running,
  failed or digest-less analysis refuses too. Instances started after the analysis are not in it.
- **Per-item compare-and-set.** The analysis stores each instance's `activityStateDigest`. Each
  item runs `MigrationService.executeBulkItem` with `expectedFromDefinitionId` = the analysis source
  and `expectedActivityStateDigest` = that digest. An instance that moved since the analysis (token
  moved, or migrated elsewhere — the definition half is asserted before target resolution) refuses
  `instance-moved-since-preview` → item **`skipped`**. A blocker that appears at dispatch
  (`unmapped-activities`, `scope-collapse-token-loss`) refuses before any engine contact → `failed`.
- **Rails.** Reason ≥10 (job level), ticket per engine policy, typed **count** of the executable set
  when any analysis engine is prod (`bulk-migrate-confirm-count-required` / count drift). Protected
  instances and definition keys are auto-excluded at submit as `skipped_protected`. Dangerous-set
  re-auth runs once at submit; each item skips it and the business-key token, every other tier-3
  rail runs per item. Per-item audit `migrate-instance/v2` plus the `bulk:migrate-instance`
  envelope (its payload lists the analyses, executable and `blockersNotSent` counts).
- **Pacing (R-NFR-01).** The bulk per-engine permit pool (4) and 250 ms stagger. An open breaker
  is `engine-shedding-load` in migrate's pre-flight reads too, so that engine's group pauses and
  the job ends `INTERRUPTED` with the rest `not_run`.
- **Outcome classes.** `ok` (the observed definition id is recorded) · `skipped` (moved / no
  longer running) · `skipped_protected` · `failed` (engine rejected the document, or a pre-flight
  refusal) · `unknown` (post-dispatch timeout; **Verify now** re-reads the instance's
  `processDefinitionId`: on the target ⇒ `ok`, else stays `unknown` with evidence) · `not_run`.
- **Resume.** Only "Continue as new job" / per-item Retry (`POST /api/bulk` with `continuedFrom`):
  for this verb that door accepts only the prior job's `not_run`/`failed` items with their analysis
  reference, re-checks ADMIN and reason, inherits the ticket, and does not re-ask the typed count
  (the original submit attested a superset).

Proven by `BulkMigrationIT` (rung 4, 6.8 + 7.1, 202 items, engine-7 breaker forced open mid-run,
continuation to completion).

### 7.2 Hierarchy-aware migration — children first, then parent (#497)
A parent and its call-activity children are separate process instances; migrating the parent does
not touch them (§3, "child executions left on their own definition"). A hierarchy plan migrates the
whole running tree in **one** bulk job of the same verb, `migrate-instance`: deepest level first,
the parent last. There is still no cross-instance transaction — each instance is one engine call
with its own audit row, and a partial result is reported per instance.

**Plan (read-only, stored).** `POST /api/migration/hierarchy/plans?engineId=` with exactly one of
`rootInstanceId` or `cohort` (the S2 filter; its instances are the roots, resolved server-side).
The BFF walks the **running** call-activity tree top-down with the Hierarchy tab's own per-node
read (`POST query/historic-process-instances`, `superProcessInstanceId` + `finished:false`) and
its caps, and stores the result (`migration_hierarchy_plan`, V28). One read per visited node, so
the read count is bounded by the node cap however wide a level is. An engine that does not answer
during the walk (`engine-unreachable`) or answers with an error (`engine-read-failed`) is a 502
and no plan is stored.

| Cap | Value | When it is hit |
|---|---|---|
| depth | `inspector.hierarchy-max-depth` (10) | children below it are counted, not walked: truncation `depth` |
| breadth per node | 50, or the engine's `max-page-size` if lower | the node's exact running-child total is recorded: truncation `breadth` |
| nodes | 500 | the walk stops, no further read: truncation `nodes` |
| roots | the cohort cap (500) | truncation `roots` |

A plan with any truncation is **not executable** (`hierarchy-plan-truncated`): children-first
cannot be kept over a tree that was not fully read. A 10k-child multi-instance call activity costs
one read at its parent and is reported with its exact total; migrate that level as a cohort (§7.1)
and plan again.

**Expiry.** A stored plan is a snapshot of the tree. A plan older than
`inspector.hierarchy-plan-max-age` (default `PT24H`, at least one second, rejected at boot
otherwise) is refused at submit with `hierarchy-plan-expired` (409, "Build a new plan"); a plan of
exactly that age still submits. The plan view reports it as not executable with the same reason.
The daily retention job (`AuditRetentionPurger`, also when no audit partition aged out) deletes
expired plans and their group rows; the group analyses and finished jobs stay. A failed delete is
logged and retried on the next run.

**Circular references.** A node whose definition key is also the key of one of its ancestors (a
process that calls itself, directly or through others) is listed in `circularReferences`
(definition key, instance, ancestor instance, depth). It is reported, not skipped: the instance
tree is still a tree, so these instances stay in the plan and are ordered by their own depth. An
instance id that comes back under a second parent (not possible on a real engine) is truncation
`instance-cycle` and the plan is not executable.

**Groups.** The tree is grouped by source definition id (key and version). Each group needs a
decision: `PUT /api/migration/hierarchy/plans/{id}/groups {definitionId, skip | toDefinitionId?,
mappings?}`.

| Status | Meaning |
|---|---|
| `PENDING` | no decision yet |
| `ANALYZING` | configured; the estimate is still running |
| `CONFIGURED` | the estimate finished. `executableCount` instances will be sent, `blockerCount` will not |
| `ANALYSIS_FAILED` | the estimate stopped (engine unreachable). Configure again |
| `SKIPPED` | the operator leaves these instances on their version |

Configuring a group runs the cohort analysis (§14.12) over exactly that group's instances — the
plan's tree is the scope, not a filter — so each instance gets the §14 estimate and a stored
`activityStateDigest`. Hub's "No instances" status does not exist here: the tree is built from
running instances, so a definition with none is not in the plan.

**Execution.** `POST /api/bulk/migrate-hierarchy {planId, reason, ticketId?, confirmedCount?}`
(ADMIN on the plan's engine, checked before the plan is resolved). Refusals: `hierarchy-plan-expired`,
`hierarchy-plan-truncated`, `hierarchy-plan-incomplete` (a
group is undecided), `hierarchy-nothing-executable`, and the analysis refusals of §7.1. Every
instance of a configured group is one item, `jobRef` = its group's analysis id, plus two fields:
`level` (its depth, the root is 0) and `parentInstanceId` (its nearest ancestor that is also an
item — a skipped group in between is transparent). All of §7.1's rails apply unchanged (reason,
ticket, re-auth once, protected auto-exclusion, per-item compare-and-set, `migrate-instance/v2`
audit per item, pacing, circuit pause, Verify now); prod types the **executable count**.

- **Order.** The runner dispatches one level at a time, deepest first, and starts a level only
  after every item of the level below is settled. Inside a level the usual permit pool and stagger
  apply.
- **A child that still has to be migrated blocks its parent.** Before an item is dispatched, every
  item that names it as parent must have settled `ok`, or have nothing left to migrate (below).
  Otherwise the parent settles `not_run` with the cause: `blocked by child <engine>:<id> (<state>:
  <the child's own detail>)`. That covers a `failed` child, an `unknown` child (never re-fired,
  never assumed applied), a `skipped_protected` child, a `not_run` child (so the block travels up
  the chain to the root), and an instance the analysis blocked — it is listed `not_run` at submit
  ("not sent — the analysis blocked this instance: …") and never sent.
- **Nothing left to migrate releases the parent.** For a child that settled `not_run` or
  `skipped`, the runner reads the child once, read-only, right before its parent would be
  dispatched (`GET runtime/process-instances/{id}`): the child is **no longer running**, or it is
  **already on its target definition** (someone else migrated it). Either way the parent goes. It
  does not matter when that happened: after the analysis (the per-item compare-and-set skipped
  it) or **before** it (a child that ended or was moved between
  "plan stored" and "group configured" is a blocker in its group's analysis — preview refuses
  `instance-not-running` or `same-version-target` — so it is listed unsent). A failed read
  counts as "still to migrate". A `failed`, `unknown` or `skipped_protected` child is never
  released this way: those outcomes need the operator.
- **Re-read at dispatch: a running child that is not in the plan blocks its parent.** The plan
  holds the children that ran when it was stored. Right before an item is sent (every item, a leaf
  too), the runner reads its running children again with the plan's own per-node read. A running
  child that is neither a node of the stored plan nor an item of the job — started after the plan
  was stored, for example by the next loop of a sequential call activity — blocks the item: it
  settles `not_run` with `blocked by running child <engine>:<id> that is not part of the plan`,
  the block travels up the chain like any other, and siblings continue. A running child of a
  **skipped** definition is a node of the plan and does not block. The way out is a new plan,
  which holds the new child. The read fails closed: if it errors, or returns fewer children than
  the engine counts (more than one page), the item settles `not_run` with `running children could
  not be re-read`. If the plan row was purged while its job (or a continuation) is still running,
  only the job's own items count as planned. One extra read per item; a child that starts between
  this read and the engine call is not seen (there is no cross-instance transaction).
- **Never the reverse.** A parent's outcome does not touch its children, which have already
  settled. Siblings and sibling subtrees are independent.
- **One audit correlation id.** The envelope row `bulk:migrate-instance` (payload:
  `hierarchyPlanId`, roots, levels, per-group analysis and target, `circularReferences`) and every
  item's row carry the submit request's correlation id.
- **Resume.** "Continue as new job" keeps each item's level and parent, and an item the analysis
  blocked stays listed and unsent in the new job. A parent can be continued only together with
  its unresolved children, or once a read shows them on their target or no longer running;
  otherwise `hierarchy-child-unresolved` (409).

Proven by `HierarchyMigrationIT` (rung 4, 6.8 + 7.1): the seeded 3-level tree
`demoHierarchyRoot` → `demoHierarchyA` → `demoHierarchyB` migrates in one plan with the order
shown by the audit timestamps and one correlation id; a suspended B leaves A and Root `not_run`
with the named cause and on their old version, and the continuation finishes the tree in order;
a B that was migrated to its target, or that completed, between "plan stored" and "group
configured" is listed unsent and A and Root still migrate; a parent that starts one child per loop
(`demoHierarchyLoop`) whose second child started after the plan was stored settles `not_run`
naming that child and stays on its version, and a new plan then migrates it; a definition that calls itself
(`demoHierarchyRecursive`, three levels of one definition) is reported in `circularReferences`
and migrated deepest first; prod needs the typed count; a 60-child multi-instance level under a
10-row child read is reported and the plan refused; a self-calling chain 12 instances deep is
cut at the depth cap, reported at the node where the walk stopped, and refused.

The 10k case is an on-demand test in the same class, not a CI leg (starting 10,000 instances
takes minutes and bloats the engine, so it runs against a throwaway flowable-rest):
`PI_ENGINE_A_PORT=<port> PI_IT_HIERARCHY_WIDE=10000 mvn verify
-Dit.test='HierarchyMigrationIT#aVeryWideLevelCostsOneReadAndIsReportedWithItsExactTotal'`
(fixture `demoHierarchyFanout`, cardinality from the start variable `children`). Measured
2026-11-12 on flowable-rest 6.8.0 (H2): 10,000 running children under one parent, plan stored in
0.7 s with 11 nodes (the parent and one 10-row page), truncation `breadth` with `total` 10000,
the BFF kept answering, and the submit was refused `hierarchy-plan-truncated`. The node cap (500)
and the `unknown` child are unit-tested only (`HierarchyTreeTest`, `HierarchyBulkJobTest`), as are
the plan expiry boundary (`HierarchyPlanServiceTest`) and the failed re-read; the purge of expired
plans runs against real Postgres in `AuditRetentionPurgerIT` (nightly).

**Plan builder (UI).** The Hierarchy tab of a running instance has **Migrate this hierarchy…**
(ADMIN on the engine; greyed with the reason below that). It opens `HierarchyMigrateModal`, which
is a thin screen over the routes above and decides nothing itself:

- Opening it stores a plan with `rootInstanceId` = the instance being looked at (its running
  descendants; not its parents). Closing and reopening reads the tree again into a new plan; the
  ones left behind expire and are purged (above).
- The tree is drawn from the plan's `nodes` (instance, definition, level, the group's status).
  Truncations are listed with where the walk stopped and `enumerated` of `total`; circular
  references are listed as reported.
- One block per source definition with the status the plan reports — **Pending** (`PENDING`),
  **Analyzing…** (`ANALYZING`), **Configured** (`CONFIGURED`, with target version, sent and
  not-sent counts), **Analysis failed** (`ANALYSIS_FAILED`), **Skipped** (`SKIPPED`) — a target
  version select (the other deployed versions of that key, latest preselected), an optional
  mapping, **Configure** and **Skip**. Both can be pressed again to change the decision. While
  any group is `ANALYZING` the stored plan is re-read once a second.
- The mapping is the JSON array of the single-instance editor's Expert mode (§1), checked in the
  browser for shape and again by the BFF. The table and Diagrams modes are not offered here: the
  plan API returns no per-definition activity list to fill them.
- Submit is enabled when the plan says `executable`, with the cohort rails (reason, optional
  ticket, on prod the typed `executableCount`). It sends `{planId, reason, ticketId?,
  confirmedCount?}` only; `notExecutableReason` is shown verbatim otherwise. The job opens in the
  operations drawer, which shows its per-level progress.

Pinned by `HierarchyMigrateModal.test.tsx`, `HierarchyTab.test.tsx` and the hermetic Playwright
spec `e2e/hierarchy-plan.spec.ts`. A cohort-rooted plan (`cohort` instead of `rootInstanceId`) has
no screen; it stays API-only.
### 7.3 Case migration at scale (#500)

Measured 2026-11-12 on live `flowable-rest` **6.8.0** and **7.1.0** with the fixture
`demoCaseMigration` (v1: human tasks `reviewTask`, `extraCheck`, `optionalNote`; v2 drops
`optionalNote`, adds `approveTask`):

| Call | 6.8.0 | 7.1.0 |
|---|---|---|
| `GET cmmn-repository/case-definitions/{id}` | No `resourceName` field. The model name is the tail of the `resource` URL (`…/deployments/{id}/resources/{name}`). | same |
| `POST cmmn-runtime/case-instances/{id}/migrate` `{toCaseDefinitionId}` on a case whose live plan items all exist in the target | **200, empty body.** Case and plan items carry the target definition id. A plan item that is new in the target (`approveTask`) is **not** created. | same |
| same call on a case with a live plan item the target lacks (`optionalNote`) | **200.** The plan item stays `active` on a model that does not define it and its task keeps the old definition. Completing that task is **500**, terminating the case is **500**, deleting its history is **500**. | **200.** The plan item and its task are gone: live work is ended without an error. |
| `GET cmmn-runtime/case-instances?caseDefinitionId=` with `businessKey`, `startedAfter`, `startedBefore` | all narrow `total` | same |
| same with `businessKeyLike` | **ignored**: `total` is the unfiltered set | narrows `total` |
| `POST cmmn-repository/case-definitions/{id}/batch-migrate` `{toCaseDefinitionId}` | Spring 404 (no route) | **200, empty body.** Every running case of that version, no filter. |
| the batch record | — | The CMMN API has no batch route. `GET management/batches?batchType=caseMigration&searchKey={source id}` on the **process** API lists it (`searchKey2` = target id, `status` `inProgress` → `completed`, `completeTime` null until then). `GET management/batches/{id}/batch-parts` is a bare array: `scopeId` = case id, `scopeType` `cmmn`, `status` `success`. The parts were `success` within a second; the batch row reached `completed` about 12 s later. A part the engine cannot apply (a document with `activatePlanItemDefinitions` naming a plan-item definition the target lacks) has `status` **`fail`**, the case stays on the source, `GET management/batch-parts/{id}/batch-part-document` carries `resultStatus` `fail` with the engine's `resultMessage`, and the batch row still reaches `completed` (about 24 s later). `DELETE management/batches/{id}` is 204. |
| `POST cmmn-history/historic-case-instances/{id}/migrate` on an ended case | Spring 404 | **200.** The historic row carries the target id. |
| same on a running case | — | **500** `Historic case instance has not ended and can only be migrated with the regular case instance migrate method` |
| `POST cmmn-repository/case-definitions/{id}/migrate-historic-instances` | Spring 404 | **200.** The ended cases of that version carry the target id. Cases still running on the version stay on it. |
| by-definition `migrate` with `{}` / an unknown target | Spring 404 | 404 `no case definition deployed with key 'null'` / 500 `Cannot find the case definition to migrate to` |

The engine's own batch document also has `activatePlanItemDefinitions`,
`terminatePlanItemDefinitions`, `moveToAvailablePlanItemDefinitions` and the `changePlanItemIds*`
lists (7.1 `batch-document`). The Inspector sends `toCaseDefinitionId` only: a case mapping editor
is not built.

**The pre-check, and why it blocks.** One implementation (`CaseMigrationPrecheck`) for the single
door, the cohort analysis and the by-definition batch: every live plan-item **definition** id of
the case must exist in the target model. A miss is a blocker, not advice. Both majors answer 200
to exactly that shape, 6.8 leaving a case that can no longer be completed or terminated over REST
and 7.1 ending the plan item silently, so the engine's own rejection cannot be the backstop. The
single door shipped in #592 read `resourceName` from the definition row and so refused every real
case with `target-model-unavailable`; it now derives the name from `resource`.

**Case cohort — the same three steps as §7.1, with the CMMN endpoints.**

- `POST /api/case-migration/cohorts/preview?engineId=` counts the running cases of one source
  version (`fromCaseDefinitionId`, optional exact `businessKey`, `startedAfter`/`startedBefore`).
  `businessKeyContains` needs 7.x: on 6.x the BFF refuses `version-gate` before the engine, because
  the engine would silently return every case. Cap 500, strategy `per-case`.
- `POST /api/case-migration/analyses?engineId=` runs the pre-check per case (the target model is
  read once). A case is a blocker (its reason, and the missing definition ids counted per id) or
  clean. The row is stored in `migration_analysis` with `taxonomy_version` **0**: the §14 BPMN
  taxonomy does not apply to a case, and that value is how the two kinds are told apart. The
  process analysis read and `POST /api/bulk/migrate` answer 404 for a case row;
  `GET /api/case-migration/analyses/{id}` answers 404 for a process row. Each clean case's
  compare-and-set baseline is stored: the source definition id (a column) and the sorted list of
  its live plan-item definition ids. Source and target must be versions of the same case key.
- `POST /api/bulk/migrate-cases {analysisIds, reason, ticketId?, confirmedCount?}` is the bulk verb
  **`migrate-case`**. Same rails as §7.1: ADMIN on every analysis engine, reason ≥10, ticket per
  engine policy, typed **count** of the executable set once an engine is prod, re-auth once at
  submit, a partial / running / failed analysis refused, `analysis-overlap`. Each item is the
  single-case `migrate-case` verb (`CorrectiveActionService#executeCaseMigrationBulkItem`), skipping
  only re-auth and the typed case id. Before the audit row and before any engine call the
  server-fresh restatement is compared with the baseline: a different definition or a different
  live plan-item set refuses `instance-moved-since-preview` → **`skipped`**. A case that ended
  (`case-not-running`) or already runs the target (`same-definition-target`) is `skipped` too. A
  blocker that appeared since the analysis (`plan-item-not-in-target`) is `failed`, nothing sent.
  Audit: one `migrate-case` row per sent case (`migrate-case/v1`) plus the `bulk:migrate-case`
  envelope. Verify now re-reads the case's definition id. Continue as new job takes only the prior
  job's `not_run`/`failed` items.
- Protection (R-SAFE-05) has no case scope (#184), so nothing is auto-excluded for a case job.

**The 7.x-only doors.** Tier 3 each: ADMIN, writable engine, CMMN capability, then the version
gate — on a non-7.x engine ProblemDetail **`version-gate`** ("… is behind the Flowable 7.x version
gate: needs Flowable 7.x (engine 'x' is 6.8.0) … Refused before any engine call") before any
engine read. Then re-auth, reason ≥10, ticket, a server-fresh restatement (source and target
deployed, same key, not equal), the prod confirmation, a fail-closed audit row with payload
`migrate-case/v1` (`route`, `enginePath`, from/to ids, the count), ONE engine call, never retried.

| BFF door | Engine route | Restatement and prod token | Audit action |
|---|---|---|---|
| `POST /api/case-definitions/{engineId}/{caseDefinitionId}/migrate-batch` | `…/batch-migrate` | Count of running cases on the source (0 ⇒ `nothing-to-migrate`). Refused `plan-item-not-in-target` when the target model lacks any plan-item definition of the **source model**: the batch has no per-case check, so only an additive target is sent; anything else goes through the cohort. The model read is a `definitionRef` scan that accepts either XML quote; a source model it reads nothing from is refused `source-model-unreadable` (422) instead of being sent unchecked. Prod: typed running count. | `migrate-cases-batch` |
| `POST /api/case-definitions/{engineId}/{caseDefinitionId}/migrate-historic` | `…/migrate-historic-instances` | Count of ended cases on the source. Prod: typed ended count. | `migrate-historic-cases` |
| `POST /api/cases/{engineId}/{caseInstanceId}/migrate-historic` | `historic-case-instances/{id}/migrate` | The case must be in history and ended (`case-still-running` otherwise). Prod: typed case id. | `migrate-historic-case` |

A batch answers 200 before any case has moved. The result names the batch id it read back and says
so; `GET /api/case-definitions/{engineId}/{caseDefinitionId}/migration-batches` lists the engine's
batches from that source with the parts counted by the engine's own status string and a sample of
the case ids whose part is not `success`. Nothing polls a batch on the operator's behalf except the
open page. The synchronous by-definition `migrate` and `batch-migrate-historic-instances` are not
exposed: the first is the batch without a record to read, the second was not needed.

**On-ramp.** `GET /api/case-definitions/{engineId}/{key}/versions`: every deployed version of a
case key with its RUNNING and ended case counts (count-only), plus `definitionRoutesGate` — null
on 7.x, otherwise the sentence the UI shows beside the greyed batch and historic controls.

Proven by `CaseMigrationIT` (rung 4, real 6.8 + 7.1, profile `it-case-migration`: the `it-findings`
registry plus a prod twin of the 7.1 engine): 6.8 single case, 6.8 cohort (blocker never sent,
out-of-band migrate and a changed plan-item set both `skipped`, typed count on the prod twin),
"Continue as new job" and "Verify now" for `migrate-case` through `POST /api/bulk` and
`POST /api/bulk/{id}/items/{n}/verify` (the prior job's rows are written through the BFF's own
store, because an interrupted job and a lost answer cannot be produced on demand), 6.8 refusing
all three 7.x doors on ids the engine has never seen; 7.1 single case, cohort with the `contains`
filter, batch, both historic doors, the batch refused for a single-quoted source model that loses
a plan item, a failed batch part counted as `fail` with its case named, and the typed
confirmation of all three doors on the prod twin (count missing, count wrong, case id wrong, then
the right one).

### 7.0 Why batch was deferred (2026-07, historical)
By-definition migration returns an async **`Batch`**; work drains via batch-part jobs and you poll
`GET /management/batches/{id}` (+ parts). This breaks the single-call doctrine three ways: (a) the
POST returns *before* any instance migrates ("200 = done" is false); (b) per-part outcomes arrive
over time and fail INDEPENDENTLY — no single ok/failed/unknown to close the audit on; (c) polling a
batch is the opposite of "no auto-retry / UNKNOWN on timeout". The 2026-10-22 measurement confirms
that shape and adds the fact that the batch cannot express a filter, so the cohort door does not
use it.

## 8. Frontend (slice-1)
- **Entry**: (a) instance Details action menu — "Migrate — move this case to a newer process
  version" (glossary tooltip); (b) the definition-versions view row. Both ship in slice-1.
- **Wizard (3 steps, reuse ChangeStateModal/RestartModal patterns):**
  1. Pick target version (default latest, from the versions endpoint).
  2. Click **Validate** (explicit — Panel: anchors the audit `validationDigest`, keeps the
     "engine approved" moment legible, one interactive-lane call per deliberate action rather than
     per keystroke). Result panel: red summary line ("2 activities can't be auto-mapped") over
     structured message chips (engine text verbatim, `activityId` as a deep-link where parseable);
     the "engine checked this" banner (or the UNCHECKED banner on a validate-gap engine). A
     targeted `from→to` dropdown appears ONLY for each flagged activity; re-validate after mapping.
  3. Reason (≥10) + typed `MIGRATE` on prod → **Execute** → re-fetch instance state (no optimistic
     update). Show-as-cURL is server-computed.
- Optional read-only "show diagram (old | new)" disclosure. The dual-canvas mapping editor
  shipped later with #498 (the **Diagrams** mode of the mapping editor, §1).
- Capability-gated: greyed with reason on `migration`-false engines; UNCHECKED-labelled on
  validate-gap engines.

## 9. Known limitations to document (RUNBOOK + tooltip)
- Migration moves tokens + remaps activities; it does **NOT** transform process variables, fix
  external-system integrations (service tasks / listeners / event registries), or handle changed
  variable types / new mandatory variables. Existing variables are retained as-is.
- **Timer / message / signal boundary events are re-subscribed** on migrate — a re-subscribed
  timer resets its due date. Note in the delta + audit.
- Call-activity child instances are not migrated.
- No undo. RUNBOOK carries the recovery procedure (validate-back → forward-migrate to the prior
  version; DB backup guidance for high-stakes prod), not a one-click button.

## 10. Testing (engine-harness — dockerized engines, never mocked)
- **P0 wire-shape spike IT**: seed `demoMigration:1`/`:2` (v2 renames an activity → forces the
  flagged-mapping path; validate-bpmn skill). On 6.x AND 7.x: validate (expect an unmapped
  message), map, validate (valid), migrate, assert runtime token on the v2 activity and
  `processDefinitionId` advanced. Confirm the two path strings + validate-response shape.
- **Guard ITs**: suspended→409; ended→404; same-version→409; cross-key→422; cross-tenant→refused;
  capability-off→409; validate-gap→UNCHECKED path; RBAC<ADMIN→403; prod-no-typed-confirm→refused;
  read-only→403; **instance-moved-since-validate→409** (the §5 CAS assertion); call-activity-child
  present→blast-radius copy + child count.
- **Outcome ITs**: engine-reject verbatim + audit `failed`; post-dispatch timeout → `unknown`.
- ArchUnit / Spotless / ESLint green; schema regen via a throwaway BFF port (parallel-session gotcha).

## 11. Phasing (implementation plan)
- **P0 — spike ✅ DONE 2026-07-09** (live on 6.3.1 / 6.8.0 / 7.1.0, bytecode-verified; see §2 +
  top-of-doc callout). Locked: execute path `POST /runtime/process-instances/{id}/migrate`,
  document field `activityMappings` (three forms), capability cliff at 6.5. **Disproved: any REST
  validate endpoint exists (Java-API only).** `demoMigration` v1/v2 seed authored
  (`docker/processes/demo-migration-v{1,2}.bpmn20.xml`). **Panel RE-LOCK DONE 2026-07-09 → P1
  unblocked; build to the "P0 RE-LOCK DECISIONS" above, NOT the pre-spike §0/§5/§6/§8 text.**
- **P1 — backend + on-ramp (2–3 days):** `MigrationService` (clone `FlowSurgeryService` rail
  order + the §5 `activityStateDigest` CAS, decision P0-3/P0-4); `FlowableEngineClient.migrateInstance`
  (bodiless POST `…/migrate`, field **`activityMappings`**, tenant-threaded) — **NO `validateMigration`
  client method (no such REST endpoint); the "preview" is a BFF static diff over two
  `getProcessDefinitionModel` reads**; richer mapping DTO (three forms); `ActionVerb.MIGRATE_INSTANCE("migrate-instance",
  3, Role.ADMIN, INSTANCE)`; `migrate/preview` (BFF diff) + `migrate/execute` endpoints; versions
  endpoint; capability gating (execute-route only, two states); full guard + outcome + CAS ITs.
  spec-sync: SPEC §5 copy/badge (honest "Inspector estimate" banner, `engineValidated:false`),
  ARCH §5 RBAC, ARCH §2.5 (drift: 404 vs 500 "No endpoint"; DELETE the validate-probe row),
  IMPLEMENTATION-PLAN §474-480, RUNBOOK recovery + the acknowledged-limits disclosure.
- **P2 — frontend wizard (2 days):** gen:api; 3-step MigrateModal; explicit Validate; structured
  message chips + honesty/UNCHECKED banners; targeted mapping dropdowns for flagged activities;
  typed-MIGRATE; definition-versions view + entry (b); Playwright e2e (URL-predicate mocks) + one
  live smoke.
- **LATER (own design docs):** batch/by-definition (async `Batch` poll + per-part audit),
  cross-key, assignee/variable remap. (The side-by-side diagram mapping editor shipped with #498.)

## 12. Panel decisions (provenance)
| # | Decision | Verdict | Voices |
|---|---|---|---|
| Q1 | Mapping UI in slice-1 | **Validator-driven targeted table** (dropdown only for flagged activities); full diagram wizard deferred | A, 4-1 (Gemini×2, Safety, Flowable-API vs UX) |
| Q2 | Cross-key | **Hard 422**, its own design later | unanimous |
| Q3 | Cache validate | **MOOT (P0 re-lock)** — no engine validate exists over REST; the BFF estimate is recomputed per "Check mapping" click, nothing to cache | resolved |
| Q4 | Batch | **Defer entirely**; version the audit schema now; don't scaffold poll | unanimous |
| Q5 | Migrate-back | **Manual re-run**, no one-click (would fake an undo) | unanimous |
| Q6 | Validate trigger | **Explicit "Check mapping" click (P0 re-lock)** — computes a BFF model-diff (active-scoped, type+nesting aware), NOT an engine digest | resolved |
| Q7 | RBAC | **Tier-3 ADMIN unconditional every env**; typed-confirm is the prod escalation | unanimous |
| — | Validate-gap engine | **COLLAPSED (P0 re-lock)** — no validator on ANY engine; delete the separate probe; one uniform "Inspector estimate" banner; no "checked" badge ever | unanimous |
| — | On-ramp | **Definition-versions view into slice-1** (cohort visibility) | UX; unopposed |
| **P0-1** | Preview mechanism | **BFF static auto-map check = honest estimate; engine is ground truth at execute only** | unanimous (5 seats) |
| **P0-2** | Estimate authority | **Advisory-only — relaxes NO tier-3 rail**; a green preview shortcuts nothing | Safety; unopposed |
| **P0-3** | Execute-time CAS | **`activityStateDigest`** (multiset of (activityId,executionCount)) + def-id re-assert, replacing the impossible `validationDigest` | Safety; unopposed |
| **P0-4** | Wire-body trust | **Execute takes semantic inputs only; BFF recomputes the migration document server-side** (TOCTOU bind shown→sent) | Safety; unopposed |
| **P0-5** | Same-ID/changed-TYPE | **Loud distinct BFF warning** — the one silent-corruption path (engine 200s, token on wrong behavior) | Flowable-REST honesty; unopposed |

## 13. Parallel-build compatibility with Registry CRUD (v2)
Migration and Registry CRUD (`REGISTRY-CRUD.md`) are being built in parallel sessions. The
seams below are chosen so neither blocks the other; the collision points are called out with
the resolution.

- **Flyway — no collision.** CRUD claims **V7** (the `engine_registry` table + lifecycle/
  tombstone columns, REGISTRY-CRUD.md §10). Migration adds **NO new table** — it reuses
  `audit_entry` (payload schema `migrate-instance/v2`) and `protected_instance`. Migration therefore
  claims **no `V*__*.sql` file at all**, so the two features cannot race on a version number.
  *(Iron rule: schema is Flyway-only; migration introducing a table later would take the next
  free version at that time, not reserve one now.)*
- **`ActionVerb.java` — additive, low risk.** Migration appends one enum constant
  `MIGRATE_INSTANCE("migrate-instance", 3, Role.ADMIN, INSTANCE)`. CRUD's admin surface is a
  separate `AdminEnginesController` (REGISTRY-CRUD.md §9) governing registry lifecycle, not the
  per-instance verb catalog, so it does not touch `ActionVerb`. If both ever append here, it is
  a trivial two-line enum merge (append-only, no reordering).
- **`EngineRegistry` / capabilities — read-only overlap.** Migration only *reads*
  `registry.require(...)`, `registry.healthOf(...).capabilities()`, and the `migration` flag
  (already present in `EngineCapabilities`). CRUD *mutates* the registry (add/edit/disable
  engines) behind its own service. Migration must treat the registry as an interface it reads,
  never assume a static in-memory list — which it already does. **Coordination note:** if CRUD
  makes the registry DB-authoritative/hot-reloadable, migration's server-fresh `registry.require`
  keeps working unchanged (it re-reads per call). No shared mutable state.
- **`FlowableEngineClient` — additive methods.** Migration adds `validateMigration` /
  `migrateInstance`; CRUD adds none to this client (it manages registry rows, not engine calls).
  No overlap.
- **Generated `schema.d.ts` — expected merge noise, resolved by regen.** Both features add DTOs
  and both regenerate the OpenAPI types. A textual conflict on `schema.d.ts` is normal and is
  resolved by re-running `npm run gen:api` against the merged backend, never by hand-editing
  (iron rule). Sequence: whoever merges second regenerates.
- **`IMPLEMENTATION-PLAN.md` v2 section — small textual proximity.** Both edit the v2 bullet
  list. Migration's plan edits are confined to the Migration bullet (§474-475) + the
  design-doc pointer; CRUD's are confined to its own bullets (§567+). Keep edits bullet-local to
  avoid a merge conflict; if one occurs it is a paragraph-level resolve.
- **Frontend nav/routes — additive.** Migration adds an instance-Details action + a
  definition-versions route; CRUD adds an admin/registry route. Different router subtrees.
- **Net:** the only *guaranteed* touch-both files are `ActionVerb.java` (append-only) and
  `schema.d.ts` (regen). Both have mechanical, non-semantic resolutions. **The two features are
  safe to build on independent branches off `main` and merge in either order.**

---

## 14. Named-findings taxonomy for the preflight estimate (issue #349 design, 2026-08-04)

> Status: **✅ BUILT (issue #355).** Extends (never relaxes) the P0 re-lock.
> The literature motivation and phasing live in issues #349/#356. Everything in §14 was grounded
> in a live simulation against a real dev engine (§14.2); measured facts are labelled **[M*]**,
> what were design proposals are now shipped as described. spec-sync lockstep edits (SPEC §5 row
> wording, ARCH §4 table, REQUIREMENTS-REGISTER R-SEM-21) landed with the build.
>
> **As built:** `MigrationFinding` (9 codes since §14.13, 3 severities, `TAXONOMY_VERSION = 3`),
> `MigrationDiff`'s node-kind ladder + `instanceFindings()`, `ActivityDiffEntry.findings[]` with
> severity DERIVED from findings (so `SCOPE_REMOVED`/`BOUNDARY_REMOVED` are statuses, not
> severities), `MigrationPreview.findings[]`, the `migrate-instance/v2` audit payload, and
> `MigrateModal`'s severity-grouped findings block. Tests: `MigrationDiffTest` (rung 1, incl. a
> closed-vocabulary guard) and `MigrationFindingsIT` (rung 4, live engines, the six probe fixtures
> committed as `docker/processes/tax-probe-{a,b,c,d,e,f}-v{1,2}.bpmn20.xml`).
>
> ⚠ **§14.11 (2026-08-04) fixes a HIGH-severity data-loss regression #355 shipped**: the
> `ACTIVE_SCOPE_REMOVED` downgrade was sound for the shape that was calibrated (ONE token in the
> dissolving scope) and silently destructive for the shape that was not (TWO OR MORE). Read §14.11
> before reading §14.3's table or its downgrade-asymmetry note — both are corrected there.

### 14.0 The governing restraint — read first

The P0 re-lock ceiling governs every line of this section: **never reimplement the engine's
migration rules — stay shallow and labelled** (decision P0-1 floor/ceiling, §2). Its corollaries,
made explicit for this taxonomy:

- **P14-A — zero new engine calls.** Every finding is computed ONLY from data the preview
  already fetches: the two `BpmnStructure` model reads (`/model` JSON + `/resourcedata` XML)
  and the instance's active-execution list (`GET /runtime/executions?processInstanceId=`,
  capped 200). A finding whose predicate would need another read does not exist.
- **P14-B — severity moves only TOWARD the backstop, and the backstop must EXIST.** Where live
  calibration proved the engine accepts a case the current pre-check refuses (two such cases found,
  §14.2 M3/M4), the finding is downgraded blocker→warning and the engine's own atomic apply-time
  rejection (re-lock decision 10: "nothing was migrated — the engine rolls back the whole
  document") remains the safety net.
  **⚠ CORRECTED 2026-08-04 (§14.11).** As originally written this rule was applied to a *shape*
  ("a removed active scope") when the calibration had only covered a *sub-case of that shape* (one
  live token in it). It also silently assumed decision 10's backstop always exists. It does not:
  where the engine returns **200 and reports success while destroying live tokens**, there is
  nothing left to catch the mistake, and a downgrade is not "toward the backstop" — it is past it.
  The rule now reads: **a downgrade requires calibration of the EXACT predicate being downgraded,
  and a demonstrable failure mode that is visible to the operator afterwards.** Where measurement
  shows an invisible, unreportable loss, the taxonomy DOES add a blocker (§14.11) — that is not
  ceiling-creep, because the predicate is a count over data already held, not a model of the
  engine's migration rules.
- **P14-C — when in doubt, label.** A risk the BFF cannot observe over REST is WORDING inside
  a finding ("the estimate cannot know…"), never a new check. §14.5 lists every candidate check
  that was considered and dropped under this rule.
- **P14-D — the estimate stays advisory (re-lock decision 3, restated §14.6).** The only
  "blocking" the pre-check performs — before and after this design — is **document-construction
  impossibility**: a token-holding leaf activity with no counterpart id and no operator mapping
  leaves the BFF with *nothing sendable* (auto-map cannot invent a target; the engine rejects
  the whole document, [M7]). That refusal is about being unable to build the wire body the
  operator approved, NOT about predicting the engine's verdict. No finding, green or red,
  touches any tier-3 rail.

### 14.1 What exists today (measured baseline)

The current pre-check (`MigrationDiff` / `ActivityDiffEntry`) classifies each active activity
id into five statuses: `AUTO_MAPPED`, `MAPPED_BY_OVERRIDE`, `FLAGGED_UNMAPPED` (blocker),
`TYPE_CHANGED` (warning), `NESTING_CHANGED` (warning). The audit payload carries them as the
ad-hoc string lists `bffAutoMapped` / `bffMappedByOverride` / `bffWarnings`. (The issue text's
"`bffFlagged`" is the preview-side `FLAGGED_UNMAPPED` status: a flagged activity can never reach
an execute audit row, because execute refuses 422 `unmapped-activities` first — [M8].) These are
exactly the "ad-hoc flags" #349 asks to replace with typed, citable findings.

### 14.2 Simulation method + measured facts (auditable)

**Method.** Live run 2026-08-04 against the dev harness — engine-a, flowable-rest **6.8.0**
(:8081) with the BFF from this checkout on :8085 (dev Postgres :5433), then the engine-side
calibrations repeated on flowable-rest **7.1.0** (:8083, `flowable-7` profile). Seeded strictly
over REST (`POST /repository/deployments`, `POST /runtime/process-instances`) — no `ACT_*`
access. **Calibration scope (panel-demanded disclaimer):** the two migration-capable harness
versions are 6.8.0 and 7.1.0; **6.5–6.7 are not in the harness and remain uncalibrated** — every
severity decision below states which versions it was proven on, and the finding wording never
claims more than that. Fixtures:
the committed two-version `demoMigration` pair (`docker/processes/demo-migration-v{1,2}.bpmn20.xml`,
deployed as v69/v70 on this engine) plus three THROWAWAY probe processes (not committed; #355
turns them into committed IT fixtures, §14.9):

- `taxProbeA` v1: `start → subProcess scopeA { startA → stepA(userTask) → endA } → end`;
  v2: `scopeA` **removed entirely**, `stepA` keeps its id at the process root.
- `taxProbeB` v1: `stepT` is a **userTask**; v2: same id `stepT`, now a **sync serviceTask**
  (`flowable:expression="${1 + 1}"`).
- `taxProbeC` v1: `stepC(userTask)` with interrupting **boundary timer** `bndC` (PT72H);
  v2: `stepC` unchanged, boundary timer **removed**; v3: **identical** boundary timer to v1.

All migrations below ran on the dev engine only. Facts:

- **[M1] Preview wire shape (real BFF `POST …/migrate/preview`).** For a `demoMigration`
  v69 instance parked on `reviewTask` targeting v70 (rename → `approveTask`):
  ```json
  { "engineId":"engine-a", "fromDefinitionId":"demoMigration:69:…", "toProcessDefinitionId":"demoMigration:70:…",
    "engineValidated":false, "executable":false,
    "activities":[ { "fromActivityId":"reviewTask", "fromType":"userTask", "fromName":"Review order",
        "status":"FLAGGED_UNMAPPED", "toActivityId":null, "toType":null,
        "detail":"No activity with id 'reviewTask' exists in the target version — …", "blocker":true, "warning":false } ],
    "targetActivities":[ {"id":"start",…}, {"id":"approveTask","name":"Approve order","type":"userTask"}, {"id":"end",…} ],
    "activityStateDigest":"080769936dab…", "callActivityChildCount":0,
    "restBody":{ "toProcessDefinitionId":"demoMigration:70:…", "activityMappings":[] },
    "summary":"Migrate this instance from v69 to v70. 1 active activit(ies) can't be auto-mapped — pick a target for each.",
    "banner":"Inspector pre-check — this is not a Flowable validation. …" }
  ```
  With the operator mapping supplied, the same entry becomes `MAPPED_BY_OVERRIDE`,
  `executable:true`, and `restBody.activityMappings` carries
  `{"fromActivityId":"reviewTask","toActivityId":"approveTask"}`; execute then landed the token
  on `approveTask` (engine 200; post-migrate re-read observed `demoMigration:70:…`).
- **[M2] Scope executions and boundary events ARE in the active-activity list** (identical
  shape on 6.8.0 and 7.1.0). A token on `stepA` inside `scopeA` yields THREE runtime
  executions: the instance root (`activityId:null`, filtered out), the **scope execution**
  (`activityId:"scopeA"`) and the leaf (`activityId:"stepA"`). A boundary timer yields a CHILD
  execution of the task execution (`activityId:"bndC"`, parent = `stepC`'s execution). The diff
  therefore classifies `scopeA` (`fromType:"subProcess"`) and `bndC`
  (`fromType:"boundaryEvent"`) as active activities.
- **[M3] Removed-scope migration: the engine accepts what the pre-check refuses** (proven on
  **6.8.0 AND 7.1.0**). Preview for `taxProbeA` v1→v2 returned `scopeA → FLAGGED_UNMAPPED`
  (**blocker**, `executable:false`) plus `stepA → NESTING_CHANGED` (`[scopeA] → []`).
  Engine-direct `POST …/migrate` with **empty** `activityMappings` returned **200** on both
  versions; afterwards the token sat on `stepA` at the root, the scope execution was gone,
  `processDefinitionId` advanced. The current blocker on the scope execution is a **false
  blocker**: through the BFF this legitimate migration is impossible today (422), while the
  engine accepts it with auto-map alone.
- **[M4] Removed-boundary migration: same false blocker** (proven on **6.8.0 AND 7.1.0**).
  Preview for `taxProbeC` v1→v2 returned `bndC → FLAGGED_UNMAPPED` (**blocker**) plus
  `stepC → AUTO_MAPPED`. Engine-direct migrate with empty mappings: **200** on both versions;
  the `bndC` execution AND its timer job were silently dropped (timer-jobs count 1→0) — the
  deadline protection vanished without any warning anywhere.
- **[M5] Boundary timer clock across an unchanged model is VERSION-DIVERGENT.** `taxProbeC`
  v1→v3 (byte-identical boundary timer), engine 200 on both versions, but: on **6.8.0** the
  timer job was recreated with `dueDate` moved from `2026-08-07T07:09:29Z` (instance start +
  72h) to `2026-08-07T07:11:12Z` (**migration time** + 72h) — the clock RESET; on **7.1.0**
  the post-migrate `dueDate` was **unchanged** (`2026-08-07T07:22:27.011Z`, the original
  start-relative deadline) — the clock was PRESERVED. Two consequences: (a) any "boundary
  events *changed*" check would be misleadingly narrow (on 6.8 the reset happens with zero
  model change); (b) the reset itself is engine-version behavior the estimate must state as
  "may", never "will" — and must never model per-version (ceiling).
- **[M6] Same-id type change: the new behavior can run IMMEDIATELY** (proven on **6.8.0 AND
  7.1.0**). `taxProbeB` v1→v2 (on 6.8 through the full BFF execute rails; engine-direct on
  7.1): engine 200, and the sync serviceTask **executed at migrate** — the instance ran to
  completion before the BFF's post-migrate re-read
  (`responseSnippet: {"observedProcessDefinitionId":"(instance ended)"}`; history confirms
  `endTime` set, definition = v2, on both versions). "The token lands on different behavior"
  understates it: the different behavior can EXECUTE as a side effect of the migrate call
  itself.
- **[M7] The engine's apply-time rejection (the backstop), verbatim on this stack.** Migrating
  the `demoMigration` instance without a mapping: HTTP **500**,
  `{"message":"Internal server error","exception":"Migration Activity mapping missing for
  activity definition Id:'reviewTask' or its MI Parent"}` — atomic (nothing moved; the
  subsequent mapped execute succeeded on the same instance). Note the engine's own wording
  names leaf ids "**or its MI Parent**" as the mapping-requiring set.
- **[M8] Audit contract as actually written.** The execute audit row's payload key set
  (captured from `GET /api/instances/{engineId}/{id}/audit`): `schema`, `engineValidated`,
  `fromProcessDefinitionId`, `toProcessDefinitionId`, `toProcessDefinitionKey`,
  `toProcessDefinitionVersion`, `activityMappings`, `bffAutoMapped`, `bffMappedByOverride`,
  `bffWarnings`, `activityStateDigest`, `activeActivities`, `childExecutionsUnaffected`,
  `businessKey`, `endpoint`, `restBody`, `reversibility`. The schema discriminator string is
  **`migrate-instance/v1`** (`MIGRATE_ACTION + "/v1"`); this doc's §7/§12 shorthand
  "`migrate/v1`" refers to that string. There is no `bffFlagged` key in any real row (see §14.1).

### 14.3 The taxonomy (proposal)

Findings are **typed annotations** carried per classified activity (and, for `INFO`, per
instance); the mapping-mechanics statuses (`AUTO_MAPPED` / `MAPPED_BY_OVERRIDE` /
`FLAGGED_UNMAPPED`) remain the execution-document machinery. Severities:

- **`BLOCKER_ADVICE`** — execute refuses 422. **Two disjoint grounds**, neither an outcome
  prediction:
  1. *Nothing sendable* (P14-D) — no wire document can be built for a token-holding activity with
     no counterpart id and no operator mapping. Panel-demanded user-facing wording (so the name is
     never read as an engine verdict): *"The Inspector cannot build a migration instruction for
     this activity — there is nothing to send. The engine is known to reject documents missing it.
     Pick a target mapping."*
  2. *Measured, unreportable destruction* (§14.11, added 2026-08-04) — the engine returns 200 and
     ends live tokens silently, so decision 10's atomic-rejection backstop is structurally absent
     and the estimate is the only place the loss can be caught. This ground is admitted ONLY on
     live measurement of the exact predicate, and only where the predicate is computable from data
     already held.
- **`WARNING`** — migrates; the operator should look first. Never blocks.
- **`INFO`** — a factual consequence of migrating this instance. Never blocks.

Classification runs per active execution id, first by **source-model node kind** (leaf /
scope-container / boundary event — all three provably present in the active list, [M2]), then
down each ladder; first match wins.

| Code | Severity | Predicate (all inputs already fetched — P14-A) | Criterion approximated (§14.7) | Provenance |
|---|---|---|---|---|
| `UNMAPPED_ACTIVE_ACTIVITY` | `BLOCKER_ADVICE` | LEAF active id (source type ∉ {`subProcess`,`transaction`,`adHocSubProcess`} ∪ {`boundaryEvent`}) with `!target.has(id)` and no operator override | state-mapping totality: every token needs a well-defined target position | [M1] [M7] — the engine itself rejects exactly this |
| `ACTIVE_SCOPE_REMOVED` | `WARNING` | active id whose source type IS a scope container, `!target.has(id)`, no multi-instance ancestor (`multiInstanceScopeOf(id)` empty), **and AT MOST ONE live token inside it** (§14.11) | change-region reasoning: the enclosing region dissolves; the single token re-homes | [M2] [M3] — engine accepted with empty mappings on 6.8.0 AND 7.1.0; **downgraded from the pre-#349 false blocker (P14-B; see the downgrade-asymmetry note below)** |
| `SCOPE_COLLAPSE_TOKEN_LOSS` | `BLOCKER_ADVICE` | same as above but **TWO OR MORE live tokens inside** the dissolving scope — counted over the ACTIVE-EXECUTION MULTISET, excluding scope executions and boundary subscriptions (they are not token positions) | state-mapping totality: tokens with no target position are DESTROYED, not re-homed | [M10] §14.11 — engine returns **200** and keeps exactly ONE on 6.8.0 AND 7.1.0; the rest end with no error, no delete reason, no job. **The only blocker the taxonomy adds, and the only one no mapping can resolve** |
| `ACTIVE_IN_REMOVED_SCOPE` | `WARNING` | LEAF active id that maps by id, but some scope id on its SOURCE `nestingPath` has `!target.has(scopeId)` (takes precedence over `NESTING_PATH_CHANGED`) | compliance/state-mapping: position preserved, containing state is not | [M2] [M3] — `stepA` `[scopeA] → []`, engine 200 |
| `NESTING_PATH_CHANGED` | `WARNING` | same id + type, `sourcePath ≠ targetPath`, every source-path scope still exists in the target | change-region reasoning (moved between still-existing regions) | existing status, retyped; live-proven shape in [M1]-family runs |
| `TYPE_CHANGED_SAME_ID` | `WARNING` (loud, distinct — decision P0-5 unchanged) | same id, different source/target element type | compliance violated silently: same position, different behavior | [M6] — wording MUST now say the new behavior **can execute immediately during the migrate call** (calibrated: a sync serviceTask ran the instance to completion) |
| `MULTI_INSTANCE_CHANGED` | `WARNING` | a MAPPED entry (auto or operator override) whose source activity and target activity differ in multi-instance presence, `sequential` flag or `loopCardinality`; appended to the ladder's result, never replacing it | compliance: same position, a different instance set | §14.13 — hand-calibrated on 6.8.0, 7.1.0, 7.2.0, 8.0.0 (#970) |
| `BOUNDARY_SUBSCRIPTION_REMOVED` | `WARNING` | active id whose source type is `boundaryEvent` with `!target.has(id)` | loss of an event-region: a deadline/compensation path silently disappears | [M2] [M4] — engine 200 on 6.8.0 AND 7.1.0, timer job dropped without trace; **downgraded from today's false blocker (P14-B; see the downgrade-asymmetry note below)** |
| `BOUNDARY_CLOCK_RESET` | `INFO` | ANY active `boundaryEvent`-typed execution exists (changed or not) | temporal-state non-preservation under re-subscription | [M5] — **version-divergent**: an IDENTICAL PT72H timer restarted at migrate time on 6.8.0 but kept its original due date on 7.1.0. Wording says "may reset", never "will"; the estimate never models per-version behavior (ceiling). Instance-specific surfacing of the existing banner clause |

**MI-scope retention (deliberate non-downgrade):** an active scope id with ANY multi-instance
ancestor (`multiInstanceScopeOf(id)` non-empty — the MI root itself, or a plain subprocess nested
inside an MI body) that is absent from the target stays `UNMAPPED_ACTIVE_ACTIVITY`
(`BLOCKER_ADVICE`). *(Widened from "IS the MI root" to "has an MI ancestor" on 2026-08-04:
a non-MI scope inside an MI body previewed green and then 500'd at execute with the engine's
"…or its MI Parent" message ([M7]). That 500 is decision 10's backstop working correctly, so the
widening is preflight HONESTY, not a safety fix.)* The
primary reason is P14-B itself, applied symmetrically: **a severity downgrade requires
calibration evidence, and no MI case was calibrated** — downgrading it would be an unproven
prediction that the engine tolerates it, which is exactly the rule-guessing the ceiling forbids.
(Secondary, non-load-bearing support: the engine's own rejection text names "…or its MI Parent"
as mapping-requiring, [M7].) `multiInstanceScopeOf` already exists in `BpmnStructure` (fed by
the `/model` JSON, the mandated MI source), so the predicate is free. The #355 MI fixture
(§14.9) gathers the evidence; if the engine proves tolerant, a later `taxonomyVersion` bump
downgrades it THEN — never speculatively now.

**The downgrade-asymmetry note (panel-probed; ⚠ CORRECTED 2026-08-04 — read the correction
first).** The two blocker→warning downgrades are calibrated on 6.8.0 and 7.1.0 only; 6.5–6.7 are
uncalibrated (§14.2). They stand — **within their calibrated predicates** — because the two failure
modes are not symmetric. Keeping the blocker on an engine that accepts the migration makes a
legitimate recovery **impossible through the BFF** (422 before any engine contact — no feedback,
no path forward; [M3]/[M4] are precisely the bad-deploy shapes this feature exists for).
Downgrading on an engine that turns out to reject it costs one execute that fails **atomically**
with the engine's verbatim message surfaced and audited — which is re-lock decision 10's *designed*
backstop path, not an accident. The finding wording carries the residual honestly: *"accepted
without a mapping by the engines we calibrated (6.8/7.1); your engine may still reject at execute —
atomically, with its exact message shown here."* Per-version severity switching was considered and
rejected: a version→behavior matrix IS a reimplementation of engine migration rules (the ceiling),
and it would rot silently as engines patch.

> **⚠ The correction (§14.11).** The argument above has a **premise that is false for one
> sub-case**, and #355 shipped that sub-case as a HIGH-severity data-loss defect. It assumed the
> cost of a wrong downgrade is always "one execute that fails atomically with the engine's message
> surfaced". For a scope collapse with **≥2 live tokens inside**, the engine does **not** reject —
> it returns **200**, reports success, and destroys all but one token ([M10], both majors). There is
> no atomic failure, no message, no delete reason and no job: **decision 10's backstop is
> structurally absent for that sub-case**, so the asymmetry the argument rests on does not hold
> there. The lesson generalises past this one finding: *a downgrade's cost is only "one honest
> engine rejection" where the engine actually rejects. Before downgrading, measure what the engine
> does with the FULL shape the predicate admits — not just the fixture that motivated it — and if
> any admitted shape produces an unreportable loss, split the predicate rather than widening the
> downgrade over it.* The scope-collapse predicate is now split exactly that way:
> `ACTIVE_SCOPE_REMOVED` (≤1 token, calibrated, warning) vs `SCOPE_COLLAPSE_TOKEN_LOSS` (≥2 tokens,
> calibrated, blocker). `BOUNDARY_SUBSCRIPTION_REMOVED` was re-examined under the same lens and
> stands: its loss (a dropped deadline) is real but the finding ANNOUNCES it explicitly and no
> token is destroyed.

**Net behavioral delta of the whole taxonomy:** two false blockers removed ([M3]/[M4] — cases
the BFF cannot execute at all but the engine accepts), **one real blocker added** ([M10] — the
lossy sub-case of the first of those, §14.11), everything else is naming, honest wording, and
audit typing. No new checks beyond the source-node-kind split, the `nestingPath`-scope-existence
lookup and §14.11's token COUNT over the same `nestingPath` — all over data already parsed.

### 14.4 Honest-wording requirements (issue point 1)

Every finding's `detail` must state what the estimate can and cannot know, in this shape —
"what we compared / what the engine will do about it / what nobody can see over REST":

- `ACTIVE_SCOPE_REMOVED` / `ACTIVE_IN_REMOVED_SCOPE`: "…the engine accepted this shape without
  a mapping in live calibration (6.8/7.1). Scope-local variables and event subscriptions of the
  removed scope have no target scope — **the estimate does not read execution-local variables
  and cannot know** what state is lost."
  ⚠ **CORRECTED (§14.11).** The shipped text said the region "dissolves and its **tokens** re-home
  outward" — affirmatively wrong, and the wording that made the loss look benign. Measured: exactly
  ONE re-homes. The copy now states the measured behavior and the instance's own count:
  *"…the enclosing region dissolves and its single live token re-homes outward. Live calibration
  observed exactly ONE token surviving a scope collapse — additional concurrent tokens inside the
  scope are ended silently by the engine (HTTP 200, no error, no delete reason, no job). N live
  token(s) are inside this scope right now, so no token is destroyed by the collapse. …"*
- `SCOPE_COLLAPSE_TOKEN_LOSS`: names the destruction, the concrete count, and that a mapping is NOT
  the remedy — *"Migrating would DESTROY live work. The subprocess scope 'X' is gone from the target
  version and N live tokens are inside it — the engine will keep 1. … The migrate call still returns
  HTTP 200 and reports success, so nothing downstream can catch this: a parallel join left waiting
  for a branch that no longer exists parks the instance forever. Supplying a target mapping does not
  help — it only changes which token survives. The Inspector refuses to send it. Migrate this
  instance before its branches fork, or deploy a target version that keeps 'X'."*
- `BOUNDARY_SUBSCRIPTION_REMOVED`: "…the deadline/compensation protection this event provided
  disappears at migrate, with no error anywhere ([M4])."
- `BOUNDARY_CLOCK_RESET`: "…boundary events are re-subscribed at migrate even when unchanged;
  a timer's clock **may restart** from the migrate call — observed on 6.8 ([M5]: a 72h timer
  elapsed 2 minutes restarted at 72h) while 7.1 preserved the original due date. **The estimate
  cannot know which behavior your engine exhibits**, and cannot distinguish timer from
  message/signal boundary events (the event-definition child is not parsed — deliberate,
  §14.5), so this is stated for all."
- `TYPE_CHANGED_SAME_ID`: "…the engine returns success and the new implementation **can execute
  immediately as part of the migrate call** ([M6]) — verify the new behavior is intended NOW,
  not later."
- The §5 banner stays verbatim (it already discloses parked jobs, parallel-join state, and
  semantic drift) — findings sharpen it per instance, never replace it.

### 14.5 Considered and DROPPED (the ceiling in action — issue point 2)

Each candidate below is dropped under P14-C, with the residual risk labelled instead:

- **Gateway/parallel-join token arithmetic** (would flag joins that can never fire after
  migration): predicting join satisfiability IS the engine's migration/execution semantics
  (varies 6.5→7.x). DROPPED — banner clause ("parallel-join state") stands.
- **Behavior/attribute drift at same id+type** (changed `flowable:expression`, listeners,
  assignee, async flags, forms): the attribute space is unbounded and engine-version-variant;
  diffing it is a slow slide into reimplementing the deployer. DROPPED — this is precisely the
  acknowledged "stable-ID semantic divergence" residual limit; stays banner-labelled.
- **Variable-scope loss analysis** (which execution-local variables die with a removed scope):
  needs per-execution variable reads (new engine calls — violates P14-A) plus the engine's
  variable-scoping rules. DROPPED — became the "cannot know" wording in §14.4.
- **Boundary attachment-diff** (`attachedToRef` re-parse to detect an event moved to another
  activity, or timer→message definition changes): would need new XML parsing for a marginal
  refinement of `BOUNDARY_SUBSCRIPTION_REMOVED`/`BOUNDARY_CLOCK_RESET`, and [M5] proves the
  dominant risk (clock reset) is change-independent anyway. DROPPED — id-presence form only.
- **MI mapping-rule modelling** (one-to-many/many-to-one legality, MI-body re-entry): engine
  rules. DROPPED beyond the single MI-root blocker retention argued in §14.3. (Still dropped:
  §14.13 later added only a comparison of two loop settings, after calibration.)
- **Event-subprocess / event-registry / message-signal re-correlation analysis**: engine +
  registry semantics. DROPPED — banner.
- **Call-activity child reasoning**: stays what it is today — a counted blast-radius guard
  ("N child instance(s) are NOT migrated"), not a finding; children are a different instance's
  state.
- **Any form of history/compliance replay** (the literature's full compliance check — §14.7):
  requires the execution history AND the engine's replay semantics. Structurally above the
  ceiling; this is the line the whole taxonomy exists to approximate *shallowly*, not cross.

### 14.6 Advisory-only doctrine restated (issue point 3 — verbatim rails)

The taxonomy changes what the estimate SAYS, never what the rails DO. Unchanged and untouched
by any finding, any severity, any color of the estimate:

- ADMIN floor, **unconditional every environment** (decision Q7/P0); reason ≥10 chars; typed
  **`MIGRATE`**/business-key confirm on prod; IRREVERSIBLE badge; dangerous-set reauth at
  execute (§3.8).
- The §5 CAS: `expectedFromDefinitionId` + `activityStateDigest` both MANDATORY (400
  `preview-required`), 409 on divergence. The digest input (sorted multiset of
  `(activityId, executionCount)`) is NOT altered by the taxonomy — scope and boundary
  executions stay IN the digest ([M2] is exactly why: their movement is real state movement).
- Execute accepts SEMANTIC inputs only; the BFF rebuilds the wire body server-fresh (P0-4).
- ONE engine call, never auto-retried; `unknown` ⇒ verify-now (P0-6/7).
- **`engineValidated=false` — constant, forever** ([M8]); no finding ever implies the engine
  checked anything. A green estimate (zero findings) shortcuts NOTHING; a red estimate gates
  NOTHING beyond the P14-D document-construction refusal that exists today.

### 14.7 Criteria mapping + citation honesty

The two R3 reference papers are **paywalled and were not obtainable** for this design pass
(checked the local papers folder and the research MCP on 2026-08-04; neither PDF present). Per
issue instruction the mapping below therefore works from the criteria **as cited in open
literature**, at named-concept granularity only — no specific claim is attributed to either
paper's text, and no page/section citations are given:

- *Correctness criteria for dynamic changes in workflow systems — a survey*, Rinderle,
  Reichert, Dadam, DKE 50(1), 2004 — DOI `10.1016/j.datak.2004.01.002`: the **compliance**
  family (an instance may adopt a changed schema when its current state/history has a valid
  counterpart under it) and change-region/state-mapping reasoning.
- *ADEPTflex — Supporting Dynamic Changes of Workflows Without Losing Control*, Reichert &
  Dadam, JIIS 10, 1998 — DOI `10.1023/A:1008604709862`: structural change operations with
  correctness guarantees (foundational for "deleting a region containing active work is the
  dangerous case").

The taxonomy approximates ONLY the token-position fragment of compliance: "does every live
token have a well-defined, same-natured position in the target schema, and does its containing
region survive?" Full compliance (history replay) and the papers' formal machinery are
explicitly NOT implemented — that is the ceiling, not an omission. `BOUNDARY_CLOCK_RESET` has
no criterion in this family; it is an empirically-proven engine behavior ([M5]) surfaced as
fact.

### 14.8 Audit `migrate/v1 → v2` payload evolution (issue point 4)

Contract precedent (R-AUD-02: "per-verb versioned schemas"; §7: version now so batch slots in;
[M8]: discriminator = `migrate-instance/v1`): additive keys may land within a version; a
**replaced or retyped** key bumps the version. Findings replace `bffWarnings`, so:

- **`schema: "migrate-instance/v2"`**, changes relative to v1:
  - **ADD `bffFindings`**: `[{ "code", "severity", "activityId", "detail" }]` — the typed
    findings the operator was shown at the preview execute was CAS-bound to. `BLOCKER_ADVICE`
    entries still can never appear in an execute row's findings **except** as
    `MAPPED_BY_OVERRIDE`-resolved history (execute refuses 422 while any is unresolved — [M8]);
    warnings/info CAN now appear for the two downgraded cases ([M3]/[M4]) that previously could
    not reach execute at all.
  - **ADD `taxonomyVersion`** (`1` as shipped by #355; **`2` since §14.11**, **`3` since §14.13**; v2 was a code addition AND a
    predicate/severity split of an existing code, both of which the rule below requires a bump for)
    — the findings-vocabulary generation, so a future vocabulary
    change is detectable without another schema bump. Bump `taxonomyVersion` on ANY vocabulary
    semantics change: code additions, code renames, **and severity reassignments of an existing
    code** (panel-demanded — an audit reader must be able to interpret a historical row's
    severity under the vocabulary that produced it). Payload KEY changes bump the schema
    string itself.
  - **REMOVE `bffWarnings`** (fully derivable from `bffFindings`; keeping both invites drift).
  - **KEEP unchanged**: `engineValidated:false`, `fromProcessDefinitionId`,
    `toProcessDefinitionId`/`Key`/`Version`, `activityMappings`, `bffAutoMapped`,
    `bffMappedByOverride`, `activityStateDigest`, `activeActivities`,
    `childExecutionsUnaffected`, `businessKey`, `endpoint`, `restBody`, `reversibility`.
- **Payload minimization (R-AUD-03) keeps findings intact.** `bffFindings` is in `AuditService`'s
  `VERBATIM_SUBTREE_KEYS`, so it survives `REDACTED` and `METADATA_ONLY` untouched, and
  `taxonomyVersion` is a `SKELETON_KEYS` coordinate. A finding entry is wholly BFF-authored — two
  frozen enum names, an activity id and static advisory text — so there is nothing to mask, while
  dropping it destroys the record of what the operator was warned about before an IRREVERSIBLE
  action. The exemption names the CONTAINER key deliberately: listing the inner `code`/`severity`/
  `detail` names in `SKELETON_KEYS` would exempt those generic names in *every* payload and erode
  "everything not listed fails toward minimization".
- No Flyway change (payload is `jsonb`); audit readers discriminate on `schema` and render v1
  rows as today. The batch reservation (§7, `bulk/…` schema family) is unaffected.
- Preview DTO (build #355): additive `findings[]` on each `ActivityDiffEntry` projection plus
  instance-level `findings[]` for `BOUNDARY_CLOCK_RESET`; existing `status`/`blocker`/`warning`
  fields stay (frontend regen via `npm run gen:api`, never hand-edited).

### 14.9 Test obligations for build #355 (engine-harness, never mocked)

- Commit the three probe topologies of §14.2 as IT fixtures (validate-bpmn rules: DI added,
  stable keys) and assert the CALIBRATED behaviors: removed-scope and removed-boundary cases
  execute **through the BFF** with warnings (the false blockers are gone) and land where [M3]/
  [M4] observed; `TYPE_CHANGED_SAME_ID` execute observes the ended/advanced instance ([M6]);
  `BOUNDARY_CLOCK_RESET` info present on every engine leg, with the timer `dueDate` RECORDED
  per version, not asserted universally — [M5] is version-divergent (moved on 6.8, preserved
  on 7.1), so a universal assert would enshrine one engine's behavior (Awaitility with
  explicit bounds, never sleep).
- An MI-root fixture proving the retained blocker path refuses 422 (and, if the engine
  accepts an unmapped MI-root shape anywhere, the backstop IT records the verbatim outcome —
  evidence for a future `taxonomyVersion` bump, not silently absorbed).
- **Added by §14.11:** probes E and F (`tax-probe-e-v{1,2}` — a two-token parallel fork inside the
  dissolving scope; `tax-probe-f-v{1,2}` — the same shape with THREE tokens and a scope RENAME
  rather than a removal). Both prove the BFF refuses 422 `scope-collapse-token-loss` with the
  instance untouched AND **no audit row** (the guard fires ahead of `audit.beginPending`, which is
  what "before engine contact" means operationally). An engine-direct recorder keeps [M10] live on
  both majors, asserting only the load-bearing invariant — a success response that destroyed a
  token — so a future engine that fixes or rejects this goes red and forces a re-argument. Probe A
  additionally now completes its migrated instance, pinning "the single-token collapse is not
  over-blocked AND stays workable".

  > **[M9] — evidence gathered by the #355 build (2026-08-04), recorded NOT acted on.** Probe D
  > (`taxProbeD` v1→v2: a parallel MI subprocess `miScope` removed, `stepM` kept at the root)
  > engine-direct with empty `activityMappings`: **6.8.0 → HTTP 200**, the MI executions collapse
  > and the two `stepM` tokens re-home to the process root (`[miScope×3, stepM×2]` → `[stepM×2]`);
  > **7.1.0 → HTTP 200** and `processDefinitionId` advances to v2, but the execution tree is
  > **UNCHANGED** (`[miScope×3, stepM×2]`) — the tokens keep reporting an `activityId` the target
  > model does not contain. The two majors DIVERGE on the resulting state, and 7.1's outcome is
  > not obviously recoverable. The retention therefore stands: a downgrade needs a design change
  > and a `TAXONOMY_VERSION` bump, and this evidence argues against one rather than for it.
  > `MigrationFindingsIT.engineDirectProbeRecordsTheMultiInstanceOutcome_andTheBffRetentionIsDeliberate`
  > keeps the observation live against whichever engine the harness runs.
- Guard ITs of §10 unchanged — no rail moved, so no guard test may change EXCEPT the two
  422-`unmapped-activities` assertions that covered the false blockers, which flip to
  warning-carrying 200-preview/execute paths.

### 14.10 Panel review record (issue-mandated, 2026-08-04)

Independent adversarial review by the two authorized reviewer models, each explicitly asked to
attack ceiling-creep in the proposed checks:

- **Gemini (gemini MCP, `gemini-2.5-flash`; `gemini-2.5-pro` was 429-rate-limited)** —
  **APPROVE-WITH-CHANGES**, five demands, dispositions:
  1. *Revert the two blocker→warning downgrades (calibration was 6.8-only).* **Partially
     accepted:** the calibration was EXTENDED to 7.1.0 in response (all four probe migrations
     re-run live; [M3]/[M4]/[M6] now hold on both majors, [M5] found version-divergent), and
     the 6.5–6.7 gap is now a mandatory disclaimer (§14.2) + per-finding wording. The revert
     itself is **rejected** with the downgrade-asymmetry argument recorded in §14.3: a kept
     false blocker makes the recovery impossible with zero engine feedback; a wrong warning
     costs one atomic, verbatim-surfaced engine rejection — the designed backstop (decision
     10). Per-version severity switching rejected as ceiling-crossing.
  2. *Downgrade the MI-root retention to warning (calling the blocker rules-creep).*
     **Rejected — inverted:** P14-B requires calibration evidence for any downgrade, and no MI
     case was calibrated; downgrading on speculation would be the actual rule-guessing. §14.3's
     justification was REWRITTEN so the engine's error text is secondary, and the #355 MI
     fixture is the designated evidence-gatherer for a later `taxonomyVersion` downgrade.
  3. *Prominent calibration-scope disclaimer.* **Accepted** — §14.2 method block + per-finding
     provenance cells + §14.4 wording.
  4. *`BLOCKER_ADVICE` user-facing wording must not read as an engine verdict.* **Accepted** —
     recommended copy added to the severity definition (§14.3).
  5. *`taxonomyVersion` must also bump on severity reassignments.* **Accepted** — §14.8.

  A confirmation round put all five dispositions (including both rejections and their
  arguments) back to the same reviewer: final verdict **ACCEPT**, no remaining objections
  ("the asymmetry argument … is compelling"; the MI-root rejection judged "principled and
  correct").
- **Copilot / GitHub Models (copilot MCP)** — **UNAVAILABLE 2026-08-04**: every call (model
  catalog and inference, retried across the session) returned HTTP **410 Gone** from
  `models.github.ai` — the endpoint itself, not a quota refusal. Per the standing rule (no
  unauthorized substitute reviewer, no self-grading in its place) the second seat is recorded
  as NOT OBTAINED; the #355 build PR should request the second review if the server is back.

### 14.11 The lossy scope collapse — a HIGH-severity regression #355 shipped, and its fix (2026-08-04)

> Status: **✅ FIXED.** `TAXONOMY_VERSION 1 → 2`; new code `SCOPE_COLLAPSE_TOKEN_LOSS`
> (`BLOCKER_ADVICE`); `ACTIVE_SCOPE_REMOVED` narrowed to its calibrated single-token predicate;
> §14.0 P14-B and §14.3's downgrade-asymmetry note corrected in place above.

#### The defect

`#355` downgraded `ACTIVE_SCOPE_REMOVED` from blocker to `WARNING` for **any** dissolving scope.
For a scope holding **≥2 concurrent tokens** that opened silent token destruction and a permanent
deadlock. Reproduced live and end-to-end (adversarially, then re-verified in this fix session on
both majors):

```
v1: subProcess scopeP { forkP ⇉ (stepP1, stepP2) → joinP }
v2: same activities, wrapper subprocess removed, ALL ids unchanged
BEFORE  [scopeP, stepP1, stepP2]      (+ the instance root, activityId null)
MIGRATE http=200                      ← no error; audit closes ok; UI says "migrated, IRREVERSIBLE"
AFTER   [stepP2]                      ← stepP1's token GONE: deleteReason null, no job, no trace
complete stepP2 → FINAL [joinP], endTime = null   ← parked FOREVER at a 2-in join whose sibling
                                                     branch no longer exists
```

- **N concurrent tokens collapse to exactly 1.** Explicit leaf mappings do not help — they only
  change *which* token survives. This is not operator error.
- A scope **rename** (`scopeA{…}` → `scopeB{…}`, all other ids identical) is affected identically:
  to the engine and to the diff it is a removal.
- **It is a regression, not a pre-existing gap.** Before #349/#355 `MigrationDiff` had no scope
  branch at all, so this shape fell to `FLAGGED_UNMAPPED` ⇒ `executable:false` ⇒ 422 before any
  engine contact.
- The §14.3 downgrade-asymmetry argument was **premised on something false here** — see the
  correction quoted inline in that note. There is no atomic rejection to fall back on.

#### [M10] — the measured behavior (live, 2026-08-04, engine-direct, empty `activityMappings`)

Probe E (`taxProbeE` v1→v2, `docker/processes/tax-probe-e-v{1,2}.bpmn20.xml`):

| Engine | HTTP | Active activity ids before → after |
|---|---|---|
| flowable-rest **6.8.0** (:8081) | **200** | `[scopeP, stepP1, stepP2]` → `[stepP2]` |
| flowable-rest **7.1.0** (:8083) | **200** | `[scopeP, stepP1, stepP2]` → `[stepP2]` |

On 6.8.0 the follow-through was also measured: completing the surviving `stepP2` leaves the
instance on `[joinP]` with `endTime = null` — unrecoverable through any inspector verb short of
`change-state` surgery or termination. **Both majors agree**, unlike the MI case ([M9]), so the
blocker rests on convergent evidence rather than one engine's behavior.

#### The fix — predicate, and why it does not cross the ceiling

For a scope `S` classified `SCOPE_REMOVED`, count the **live tokens inside `S`** and split:

```
liveTokensInside(S) = | { e ∈ activeExecutionMultiset
                          : sourceType(e) ∉ SCOPE_TYPES ∪ {boundaryEvent}
                          ∧ S ∈ sourceModel.nestingPath(e) } |

liveTokensInside(S) ≤ 1  →  ACTIVE_SCOPE_REMOVED        (WARNING — the calibrated [M3] shape)
liveTokensInside(S) > 1  →  SCOPE_COLLAPSE_TOKEN_LOSS   (BLOCKER_ADVICE — [M10])
```

- **Zero new engine calls (P14-A).** Both inputs are already held: the active-execution list
  (`GET /runtime/executions`, capped 200) that feeds the diff and the CAS digest, and the parsed
  source `BpmnStructure` whose `nestingPath` the taxonomy already uses. This is a COUNT over data
  in hand, never a model of the engine's migration rules — that is why the ceiling permits it.
- **Scope executions and boundary subscriptions are excluded**, because they are not token
  positions ([M2]). Counting them would over-block two shapes verified safe: two-level nesting with
  a single token (`[scopeOuter, scopeInner, stepX]` — three executions, ONE token) and a single task
  carrying a boundary event.
- **⚠ It must be read from the MULTISET.** `MigrationDiff.diff()` classifies per DISTINCT id
  (`new TreeSet<>(activeActivityIds)`), so a fork holding two tokens on the SAME activity id is a
  single diff row. The count is therefore taken from the raw `Collection<String> activeActivityIds`
  parameter — the multiset `MigrationService.activeActivityIds()` builds one-entry-per-execution —
  *before* that de-duplication, and threaded into `classify(…)`. Counting classified rows instead
  would reproduce the original blindness on the same-id fork.
- **No mapping resolves it**, so `MigrationService.requireExecutable()` refuses with its own code
  `scope-collapse-token-loss` (422), checked BEFORE `unmapped-activities` (which is resolvable), and
  `MigrateModal` deliberately does not offer a from→to dropdown for it. A fail-closed
  `blocked-estimate` branch catches any future blocker code with no explicit branch.

#### What did NOT change (advisory-only invariant, §14.6)

Every tier-3 rail is untouched: ADMIN floor every environment, reason ≥10, typed `MIGRATE`/
business-key confirm on prod, the mandatory `expectedFromDefinitionId` + `activityStateDigest`
compare-and-set, semantic-inputs-only execute, interactive bulkhead, ONE never-retried engine call,
`engineValidated:false` forever. `MigrationFindingsIT`'s
`everyRailRefusesIdenticallyForGreen_warning_andBlockedEstimates` now drives **four** estimates —
green, warning-carrying, blocked-unsendable and blocked-token-loss — and asserts byte-identical
refusals across all four. The single-token collapse still previews executable, migrates through the
BFF and remains **continuable to completion** (asserted end-to-end on both majors): re-blocking it
would reinstate exactly the false blocker #349 existed to remove.

#### Coverage gap closed at the same time

`MigrationFindingsIT` hard-wired every call to `engine-a` (6.8), so nothing in the suite exercised
7.1 — while §14's entire justification is "proven on 6.8 AND 7.1". A 7.x behavior change could have
invalidated a downgrade with a green suite. The calibration-carrying tests are now
`@ParameterizedTest` over `{engine-a (6.8), engine-7 (7.1)}` — both downgrades, both engine-direct
recorders ([M9] and [M10]) and both new refusal tests — backed by a dedicated `it-findings` profile
(a third engine in the shared `it-actions` registry would have widened every other suite's
cross-engine fan-out). The suite runs in CI on the `migration-findings` matrix leg (#362), which
boots `flowable-6`+`flowable-7` together so a regression of `SCOPE_COLLAPSE_TOKEN_LOSS` cannot
land green.

### 14.12 Cohort aggregation (#495)

A cohort analysis runs the same preview — the §14 findings, the current `taxonomyVersion`, no extra engine
call per instance — across the S2 filter (one page, cap 500 — #496). Each instance is counted
once: any `BLOCKER_ADVICE` is a blocker and is left out of the executable id set, with the finding
detail as its reason; otherwise a `WARNING` is a warning; otherwise the instance is clean (`INFO`
does not warn). Aggregates are activity id × finding code, counting distinct instances. The row is
stored in `migration_analysis` (filter, source, target, taxonomy version, per-code counts, the
instance ids actually estimated) and a re-GET returns that row, including a paged drill. A cohort
wider than the page is a lower bound, labelled. The banner stays "Inspector estimate — the engine
is the only ground truth at execute". Progress is an id-only `migration-analysis` event on the
existing SSE hub, not a second bus. The job calls `preview`, so the engine reads stay on the
interactive lane preview already uses, one instance at a time. Each previewed instance's
`activityStateDigest` is stored in the payload (`digests`): it is the compare-and-set baseline the
bulk `migrate-instance` job asserts per item (§7.1). The analysis itself does not migrate, and it
does not call by-definition batch-migrate.

**Engine validation in the cohort (#969, Flowable 8.0+).** On an engine with the
`migrationValidation` capability each preview already carries the validator's answer (§2.2), so
the analysis makes **one `validate-migration` read per analyzed instance** and none anywhere else:
the bulk job's execute path never validates. The call runs where the rest of that instance's
preview reads run (interactive lane, one instance at a time); it is not moved to a lane of its own,
because the whole per-instance chain shares one. The stored row and the view gain:

- `engineValidatedCount`: instances the validator answered for, out of `instanceTotal`. An
  instance whose validator call failed, or whose preview was refused, is not counted.
- `engineMessages`: `{message, instances}` groups. Flowable writes the instance's own id into its
  sentences, so that id is replaced by `…` before grouping; a group counts distinct instances and
  the list is ordered largest first, then by text.

Both are advice, like the findings: the executable set, the blocker list and every bulk rail are
the same with or without them. The cohort modal shows "Flowable's validator answered for N of M
analyzed instances" with the groups, says how many were not validated when N < M, and claims "no
problems" only for the N. On an engine below 8.0 it says engine validation is not available; a
count of 0 is never shown as a clearance. Rows stored before #969 read as 0 and no messages.

### 14.13 `MULTI_INSTANCE_CHANGED` — the ninth code (#970, 2026-12-25)

> Status: **built.** `TAXONOMY_VERSION 2 → 3`. This is a design change to the closed vocabulary:
> §14.5 dropped "MI mapping-rule modelling" because nothing had been calibrated. It has been
> calibrated now, and the finding stays inside the ceiling: it compares two fields of the model
> JSON the preview already holds, makes no engine call and predicts no verdict.

**Why.** A changed multi-instance setup under a live run is upstream flowable-engine #4360. The
static estimate showed such an activity as a clean auto-map, and the 8.0 validator (§2.2) reports
nothing for it either (measured: `{"validationMessages":[]}` for parallel → sequential, which then
fails at migrate).

**Calibration** (by hand, engine-direct, flowable-rest 6.8.0 / 7.1.0 / 7.2.0 / 8.0.0 on H2, one
user task `work`, the instance waiting in it, empty `activityMappings`). Recalibrated 2026-12-25 on
warm engines: every row 11 times on one 6.8.0 engine and 4 times each on 7.1.0, 7.2.0 and 8.0.0,
all rows interleaved, so every attempt after the first ran after earlier multi-instance instances
had existed. The first table (one attempt per row on freshly booted engines) had recorded single
6.8 outcomes as if they were stable; they are not.

7.1.0, 7.2.0 and 8.0.0 gave the same answer on every attempt:

| source → target | 7.1.0 / 7.2.0 / 8.0.0 |
|---|---|
| not multi-instance → parallel ×3 | 200, 1 open task → 3 |
| parallel ×3 → sequential ×3 | 500 |
| sequential ×3 → parallel ×3 | 500 |
| parallel ×3 → parallel ×5 | 500 |
| sequential ×3 → sequential ×5 | 500 |
| parallel ×3 → not multi-instance | 500 |
| sequential ×3 → not multi-instance | 500 |
| collection expression changed (`${a}` → `${b}`) | 200, same as "nothing changed" |
| element variable changed | 200, same as "nothing changed" |
| completion condition added (parallel ×3) | 200, same as "nothing changed" |
| parallel ×3, nothing changed | 200, 3 → 3 (see the known gaps) |
| sequential ×3, nothing changed | 200, 1 → 1 |

**6.8.0 is not repeatable.** As soon as the instance waits in a multi-instance activity, the same
migrate on the same engine ends in one of two ways, changing from attempt to attempt: the atomic
500, or 200 with the run re-created from the target model. This holds for every row, including the
two where nothing changed:

| source → target | 6.8.0: times 500 (atomic) | 6.8.0: times 200, and what happened |
|---|---|---|
| not multi-instance → parallel ×3 | 0 | 11: 1 open task → 3 (the only stable row) |
| parallel ×3 → sequential ×3 | 4 | 7: 3 open tasks → 1 |
| sequential ×3 → parallel ×3 | 7 | 4: 1 → 3 |
| parallel ×3 → parallel ×5 | 4 | 7: 3 → 5 |
| sequential ×3 → sequential ×5 | 5 | 6: 1 → 1 |
| parallel ×3 → not multi-instance | 7 | 4: 3 → 1 plain task |
| sequential ×3 → not multi-instance | 4 | 7: 1 → 1 plain task |
| collection expression changed (3 → 2 elements) | 9 | 2: 3 → 2 |
| element variable changed | 9 | 2: 3 → 3 |
| completion condition added (parallel ×3) | 6 | 5: 3 → 3 |
| parallel ×3, nothing changed | 5 | 6: 3 → 3 |
| sequential ×3, nothing changed | 7 | 4: 1 → 1 |

The counts are observations, not probabilities to rely on. When 6.8 accepts, it starts the run
again: with one of three instances already completed, `nrOfCompletedInstances` went from 1 back to
0 (parallel: 2 open tasks → 3; with cardinality 5: 2 → 5; sequential: counter back to 0).

Every 500, on every version, is the same `ACT_FK_EXE_PARENT` foreign-key violation and is atomic:
same definition, same tasks, a task still completes, the engine stays up. After every 200 a task
still completed too. The `/model` JSON keys read (`loopCharacteristics.sequential`,
`.loopCardinality`) are identical on all four versions.

**Predicate.** For every entry the ladder mapped (`toActivityId` set and present in the target,
including an operator override), compare the source activity's loop settings with those of the
activity it lands on: multi-instance in only one of the two, a different `sequential` flag, or a
different `loopCardinality` text ⇒ `MULTI_INSTANCE_CHANGED`, `WARNING`. The finding is appended:
status, mapping and any ladder finding (`TYPE_CHANGED_SAME_ID` first) stay, so the execution
document is byte-identical with and without it. An unmapped entry is not compared. One finding per
activity id, however many executions the run holds. Only the activity that is itself
multi-instance is compared; a task inside a multi-instance subprocess is covered by the
subprocess's own (active) scope entry.

**Not compared, on purpose:** collection expression, element variable, completion condition. On
7.1, 7.2 and 8.0 they migrated exactly like an unchanged setup. On 6.8 they share the fate of every
active multi-instance activity (rejected, or the run re-created, then with the new collection), and
a finding on the change would not separate them from the unchanged case.

**Severity: WARNING, never a blocker** (§14.6). On 7.x and 8.0 the engine's own atomic rejection is
the backstop. On 6.8 there is no backstop to count on: any of the changes, the sequential flag
included, can be accepted, and then the number of open tasks changes without a word from the
engine. The wording says so. Adding multi-instance is accepted everywhere and turns the one token
into a whole run; that wording does not cite #4360.

**Known gaps, not covered by this code** (no model difference, so nothing to compare; both would
need a finding on "the instance waits in a multi-instance activity", which is a new design):

- **6.8.0, any active multi-instance activity, unchanged model:** the migrate is rejected with the
  foreign-key error on some attempts and accepted on others, and when accepted the run starts
  again (completed counter back to 0, all instances open again).
- **7.1.0 / 7.2.0 / 8.0.0, active PARALLEL multi-instance activity with part of the run done,
  unchanged model:** the migrate answers 200 and the already completed instance gets an open task
  again (2 open tasks → 3 on every attempt, 2 of 2 per version; `nrOfCompletedInstances` stays 1).
  A sequential run was not affected (1 → 1, counter kept).

**Tests.** `MultiInstanceChangeFindingTest` (predicate, wording, ladder interplay, the recorded
8.0 `/model` JSON under `src/test/resources/migration/`), the vocabulary pin in
`MigrationDiffTest`, and `MigrationFindingsIT` probe G (`taxProbeG` v1 parallel ×3 → v2
sequential ×3 on 6.8 and 7.1: warned and executable on both. On 7.1 the engine's rejection is
pinned: 502 `engine-rejected`, nothing moved. On 6.8 the case accepts either measured outcome, 200
and moved or the same 502 and nothing moved. On both the instance stays workable).