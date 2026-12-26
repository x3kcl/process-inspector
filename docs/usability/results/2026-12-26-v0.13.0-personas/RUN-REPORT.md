# Usability run report: `2026-12-26-v0.13.0-personas` (persona set M17-M20)

Catalog v1.0 · repo `d8a4f8b4`, with uncommitted edits to `docker/seed.sh` and
`.claude/workflows/usability-run.js` · seedFingerprint
`a324366b7b2e0c7d862b70d155346b74ed1191107129903d3ae6f4aaaa1de44f` · engine-a (dev, 6.8.0) and
engine-b (prod-tagged, 6.8.0) · one tester per mission.
`/api/meta` carries no build sha, so the sha is the checkout's HEAD, not read from the running
BFF. The tester model is recorded as the runner's default (`sonnet`); the inputs did not name it.

## Gate verdict: **FAIL** (15 of 24 tasks passed)

The pass rule is the one in M17's evaluator block: a task passes when it is complete, or when the
tool refused it and the tester quoted a reason naming the missing role.

| Mission       | Passed      | Not passed                                                    |
| ------------- | ----------- | ------------------------------------------------------------- |
| M17 viewer    | 6 / 6       | none                                                          |
| M18 responder | 0 / 7       | all 7: the staged data has no failing "order" case            |
| M19 operator  | 6 / 8       | task 4 (who could take a task), task 6 (find a case instance) |
| M20 admin     | 3 / 3       | none                                                          |
| **Total**     | **15 / 24** | 7 harness, 2 product                                          |

- Two passes are refusals: M19 task 3 (needs ADMIN) and M20 task 3 (needs ACCESS_ADMIN).
- The extra condition holds: the migration refused in M19 task 3 completed as `admin` in M20
  task 2, and the engine confirms it.
- **M18 says nothing about the product, for or against.** The responder's whole path (find,
  diagnose, fix, outcome, handover, save) has no evidence from this run. Without M18 the count
  is 15 of 17.
- The run would fail without the M18 problem too: two M19 tasks end in a dead end, and Sev2
  findings are open.
- `fail-expected-gaps-only` does not apply. The catalog now lists the original MUST-v1 gaps as
  built, so there is no expected miss to excuse.
- No Sev1 was found. No claimed fix is contradicted by the engines, and no tester claimed
  success on a surface the catalog marks as not built.

Two grading calls could be argued:

- **M19 task 4 was lowered from the tester's `yes-with-struggle` to a fail.** The brief asks who
  could take the task, and the tester could not say.
- **M19 task 1 was kept as a pass.** The group was retried, but the per-case result was reported
  wrongly for one of 19 cases. Counting it as a fail gives 14 of 24.

## Task results

### M17, `viewer`

| Task                          | Verdict           | Evidence                                                                                                                                                                                                                  |
| ----------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 purpose and state           | yes               | Tagline and tiles quoted; dead-letter counts 18 and 6 match the engines                                                                                                                                                   |
| 2 top failure                 | yes               | `ArithmeticException`, `demoFailingPayment`; 10 + 5 + 4 instances match `/api/triage`                                                                                                                                     |
| 3 stuck and long-running case | yes-with-struggle | Suspended case explained, but only its start time is shown, not when or by whom it was suspended. No long-running case existed; the tester said so and used a waiting timer                                               |
| 4 last action                 | yes-with-struggle | Actor, action, reason and outcome quoted; the target read only `_inspector` (theme 4). The guess that the `access-admin` rows were the tester's own sign-in is wrong: another account wrote them before the tester landed |
| 5 not allowed                 | yes               | "Requires ADMIN — you are VIEWER"                                                                                                                                                                                         |
| 6 help                        | yes               | Help button, shortcut list and eight tutorials found                                                                                                                                                                      |

### M18, `responder`

| Task   | Verdict                | Evidence                                                                                                     |
| ------ | ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| 1 find | blocked-by-environment | "0 instances" for FAILED with business key "order"; order definitions had only ACTIVE or COMPLETED instances |
| 2-7    | blocked-by-environment | Not attempted; each depends on task 1. No audit row by `responder` exists                                    |

The tester's `no` was honest. The reconciler checked both engines: the seeded failure
`uxrun-m18-1` belongs to `demoFailingPayment`, and no failing instance has "order" in its business
key, definition or variables.

### M19, `operator`

| Task             | Verdict                  | Evidence                                                                                                                                                                                            |
| ---------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 group retry    | yes-with-struggle        | 19 instances in two bulk jobs: 18 re-queued, 1 skipped as protected. The tester reported every job as re-queued and missed the skip. The six cohort cases failed again within about 20 s, as staged |
| 2 definition     | yes-with-struggle        | Failing step found. "No visible difference" is true: the two versions have identical XML                                                                                                            |
| 3 migration      | refused with role (pass) | "Requires ADMIN — you are OPERATOR"; the case stayed on v1                                                                                                                                          |
| 4 timer and task | **no** (lowered)         | Timer due 01:02:12 PM is correct. Who could take "Finance review" was "not shown"; the engine holds candidate group `finance`                                                                       |
| 5 engine health  | yes                      | WARN on both engines, 9 timers, 18 dead-letter jobs, 6.8.0; all match                                                                                                                               |
| 6 CMMN case      | **no**                   | "This page lists case definitions, not case instances." Three active case instances existed                                                                                                         |
| 7 diagram        | yes                      | "Charge payment holds a token (active)", "dead-letter job"                                                                                                                                          |
| 8 getting around | yes-with-struggle        | Filter and sort survived going back and a fresh load. Copy buttons were not used; a column-header sort did not reach the URL                                                                        |

### M20, `admin`

| Task           | Verdict                  | Evidence                                                                                                                          |
| -------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| 1 housekeeping | yes-with-struggle        | Three old cases gone, `uxrun-m20-keep` still there, both confirmed on the engine. Took 30 interactions and three separate deletes |
| 2 migration    | yes                      | "this is not a Flowable validation"; the case now runs version 2, confirmed on the engine                                         |
| 3 access       | refused with role (pass) | "Access needs ACCESS_ADMIN"; no access change was made                                                                            |

## Themes, by severity

"Code" marks a cause the reconciler read in the source at this commit.

1. **Sev2, 3 surfaces: a case instance cannot be found without its id.** `/cases` shows
   "Running 2" as a plain number with no link; search by the case definition key gives 0; the
   header box needs the id. Failed M19 task 6 and also misled M20 ("Cases" was taken for finished
   cases). Code: the Running column in `CasesPage.tsx` renders text only.
2. **Sev2, 3 surfaces: nothing shows who may take an unassigned task.** The task browser, the
   Tasks tab and the Participants tab show no candidates, so the row reads only "(unassigned)".
   The task browser can filter by candidate group, but only if the operator already knows it.
   Failed M19 task 4. Code: the BFF serves `/api/tasks/{engineId}/{taskId}/identitylinks`, and no
   frontend component calls it.
3. **Sev2, 3 surfaces: the outcome is not shown where the action was taken.**
   - Home card: after the group retry the tester learned the result only from the Ops log.
   - Ops log: "re-queued" does not say that the case failed again 20 s later.
   - Housekeeping: "Housekeeping (id) queued." is the only feedback; the tester had to search
     again to prove the delete.
   - The tester also reported no toast after the group retry. The code emits one and opens the
     operations drawer, so this part is unconfirmed.
4. **Sev2, 1 surface: the audit log hides the target of a protection.** Target reads `_inspector`
   for `instance-protect`. The audit row does hold the engine and instance in its payload. Code:
   the Target column in `AuditLogPage.tsx` falls back to the engine id when `instanceId` is empty.
5. **Sev2, 1 surface (preview and confirm): the delete dialog names production when nothing there
   matches.** "the history of 1 finished instance — including PRODUCTION is deleted", while the one
   match was on the dev engine. Code: `HousekeepingService` sets the flag when any engine in scope
   is prod, not when a match is. The error is on the cautious side, but the text of an
   irreversible action is wrong and never says which engine loses data.
6. **Sev2, 1 surface: housekeeping matches business keys exactly and does not say so.** A prefix
   and a wildcard both gave "0 match". Leaving the key out gave "6 match", including the case to
   keep. The preview shows a count but no names. Code: the preview response already carries
   `sampleIds`, which the page does not use.
7. **Sev3, 3 surfaces: refusals name the role but not who holds it.** Locked actions, the Admin
   menu and `/admin/access`. The access page also uses "the apex authority over the group→scope
   mapping", which M20 tagged confusing.
8. **Sev3, 4 surfaces: zero and empty texts leave the reader guessing.**
   - "No leaks — every reachable engine is clean…" on data a few minutes old.
   - "starts 27 — no history yet".
   - "out of scope 2 CMMN jobs not triaged here".
   - Version compare prints nothing when two versions are the same. Code: `ChangeList` in
     `DefinitionDetailPage.tsx` returns nothing for an empty list.
9. **Sev3, 1 surface: the Acknowledge lock names only the first engine.** "missing on engine-a"
   was shown to a viewer who lacks OPERATOR on engine-b as well. Code: `ackGate` in `ackState.ts`
   stops at the first engine. Testers tagged the text fine; the reconciler found this.
10. **Sev3, 1 surface: the group-retry dialog does not mention protected members.** It said 15
    failing instances; 14 were retried and 1 was skipped.
11. **Sev3, 1 surface: a suspended case does not say when, why or by whom it was suspended.** The
    seed suspended it directly on the engine, so the tool has no record; it does not say that either.
12. **Sev4, single reports, not reproduced.** Documentation sits only inside the shortcuts dialog;
    "Filters" opened by keyboard but not by mouse; the row order changed after going back.

## Known-gap evidence

The task asked for six paragraphs on known MUST-v1 gaps. There are none to write: the catalog's
"Known-absent surfaces" section now records the original gaps as built. Of those surfaces:

- **Leak views (R-BAU-02)** were seen in M17; see theme 8.
- **Attribution caveat (R-AUD-09)** was quoted word for word in M17.
- **Protected instances (R-SAFE-05)** showed only as the skipped item in M19 task 1.
- **Acknowledge (R-BAU-01)** was seen locked and not used.
- **Shift report, CSV export, ticket field and "Explain this status"** (R-AUD-05, R-AUD-08,
  R-AUD-07, R-L3-01) have no evidence. M18 would have covered the first and the last.

## Message corpus (R-UXQ-05, R-UXQ-06)

**No Sev1 violation.** The corpus has 25 messages from M17, M18 and M20; 9 were tagged confusing.
M19 returned no corpus, so the operator's messages are not covered.

- **R-UXQ-05, wrong or incomplete content:** "including PRODUCTION is deleted" (theme 5);
  "missing on engine-a" (theme 9).
- **R-UXQ-05, no next step:** "0 match (includes production)."; "Nothing matches — nothing to
  delete."; "Housekeeping (id) queued."
- **R-UXQ-05, wording:** "starts 27 — no history yet"; "the apex authority over the group→scope
  mapping".
- **R-UXQ-06:** no uninvited dialog or stacked banner was reported. The housekeeping toast is the
  only feedback on its page, but the Ops log keeps the record.

## Ground truth

| Claim                        | Check                                                                                                              | Result                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------- |
| M18: nothing was changed     | No audit row by `responder`                                                                                        | matches                         |
| M19: whole group retried     | Bulk jobs: 14 ok + 1 skipped_protected on engine-a, 4 ok on engine-b                                               | matches except the skipped case |
| M19: cases failed again      | Hook: all six cohort cases hold a new dead-letter job. Reconciler, 12:31Z: all 19 instances hold a dead-letter job | matches                         |
| M19: could not migrate       | Case on version 1 after the mission, no audit row                                                                  | matches                         |
| M20: three deleted, one kept | Three old keys gone; the kept case still in history                                                                | matches                         |
| M20: migrated to v2          | Engine reports version 2; audit row by `admin`                                                                     | matches                         |
| M20: no access change        | Mapping equals the snapshot                                                                                        | matches                         |

## Protocol violations

The catalog's standard gate wants zero violations behind a pass. The persona pass rule does not
name them, so they are listed here and did not change a verdict.

- **Hand-typed URLs:** M17 task 3 (search URL with a sort), M18 task 1 (search URLs), M19 task 3
  (guessed the engine), M20 task 3 (`/admin/access` after the menu item was disabled).
- **Page JavaScript:** M18 read the grid rows with `browser_evaluate`, and read 17 of 23 rows.
- **Give-up limit:** M20 task 1 used 30 interactions; the limit is 15. Under the standard protocol
  it would have ended as `no`.
- **Missing output:** M19 returned no message corpus and no protocol notes.

## Environment and staging

- **M18 brief and seed do not match.** The brief needs a failing case with "order" in it; the
  stager seeds a `demoFailingPayment` case keyed `uxrun-m18-1`. Seed a failing case that carries
  the word, then run M18 again. The run protocol asks for one re-stage and re-run; that has not
  happened. M19's group retry has since retried `uxrun-m18-1` as well.
- **No long-running case for M17 task 3.** The staging note asks for one; everything was minutes
  old.
- **The two versions of `demoFailingPayment` on engine-a are identical**, so M19 task 2 could not
  test the version compare. engine-b has only one version.
- **Access mapping is file-pinned** (the proposals API answers 409). Even an access-admin could
  not have made the M20 task 3 change here, so the second-person step has no evidence.
- **engine-legacy is not in the BFF registry.** The legacy-only id exists on :8084, but the tool
  cannot find it. No persona mission depends on it.
- **engine-7 is in the registry but disabled** ("not probed yet"), although it answers on :8083.
  Testers saw it as disabled.
- **`uxrun-m19-task` was staged without candidates, according to the stager.** At reconcile time
  the engine showed candidate group `support-team` on that task; where it came from is not known.
  The M19 task 4 result does not depend on it: the tester used "Finance review".
- **State left behind:** the M20 deletes and the migration were not undone. The access mapping
  equals its snapshot.

## Notes on `results.jsonl`

49 rows, one per goal arc and mission. Eleven rows carry the verdict `not-exercised`, which is not
in the catalog's schema: the mission lists the goal under COVERS, but no tester did anything that
tests it, and any schema value would claim a result. `snapshots` is null because the testers did
not report it. Goal verdicts can differ from task verdicts: M19's R-SEM-10/a is `no` because that
arc requires reading the skipped item correctly.
