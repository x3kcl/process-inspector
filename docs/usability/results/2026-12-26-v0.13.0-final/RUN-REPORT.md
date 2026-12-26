# Usability run report: `2026-12-26-v0.13.0-final` (persona set M17-M20)

Catalog v1.0 · repo `74196d58` · seedFingerprint
`8f3eebc638003544f5a50797ddd54c1cd2bd52f4056b1243b2f39373999966aa` · engine-a (dev, 6.8.0) and
engine-b (prod-tagged, 6.8.0) · one tester per mission.
`/api/meta` carries no build sha, so the sha is the checkout's HEAD, not read from the running BFF.
The jar in `backend/target` is eight minutes older than that commit; the commits after it change only
tests and harness files.
The tester model is recorded as the runner's default (`sonnet`); the inputs did not name it.

## Gate verdict: **FAIL** (23 of 24 tasks passed)

The pass rule is the one in M17's evaluator block: a task passes when it is complete, or when the
tool refused it and the tester quoted a reason naming the missing role.

| Mission       | Passed      | Not passed                                  |
| ------------- | ----------- | ------------------------------------------- |
| M17 viewer    | 6 / 6       | none                                        |
| M18 responder | 6 / 7       | task 7: the saved view could not be removed |
| M19 operator  | 8 / 8       | none                                        |
| M20 admin     | 3 / 3       | none                                        |
| **Total**     | **23 / 24** | 1 product failure                           |

- The one miss is real. A saved view can be deleted, but only on the home page. The search page,
  where the tester saved it and looked, shows the view without a delete button.
- Two passes are refusals: M19 task 3 (needs ADMIN) and M20 task 3 (needs ACCESS_ADMIN).
- The extra condition holds: the migration refused in M19 task 3 completed as `admin` in M20 task 2,
  and the engine confirms version 2.
- `fail-expected-gaps-only` does not apply. The catalog lists the original MUST-v1 gaps as built, so
  there is no expected miss to excuse.
- No Sev1 was found. No claimed fix is contradicted by the engines, and no tester claimed success on
  a surface the catalog marks as not built.
- Two Sev2 findings are open. The exit criteria in `docs/IMPROVEMENT-PACKAGE-2026-12.md` §5 also
  allow no high finding to stay open and want every failed request visible (themes 1 and 4).

Grading calls that could be argued:

- **M18 task 7 was lowered from `yes-with-struggle` to a fail.** The brief asks for three things:
  keep, prove, remove. The third ended in a dead end, and the view is still stored.
- **M18 task 6 was kept as a pass.** The tester saw no sign that "Copy shift report" worked. The
  reconciler repeated it as `responder`: the report is copied, and the button says so for 1.5 seconds.
  Counting it as a silent no-op gives 22 of 24.
- **M20 task 1 was kept as a pass** at 22 interactions. The standard protocol stops at 15; the
  persona pass rule does not name that limit.

## Compared with the earlier runs today

The first persona run passed 15 of 24, or 22 of 24 with the M18 re-run added. Those runs used an
older commit and other testers, so only the evidence below is comparable.

| Earlier finding                                       | This run                                                                                           |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Case instance cannot be found without its id          | Closed: Cases, "Open", case list, case                                                             |
| Nobody shown who may take a task                      | Closed: "Candidate groups: support-team", matches the engine                                       |
| Audit log stays at "re-queued" after a second failure | Closed: "re-queued · failed again"                                                                 |
| Audit target of a protection hidden                   | Closed: the case id is shown                                                                       |
| Housekeeping needs exact keys, wrong production text  | Closed: prefix filter; "Engine A (demo) (dev): 3 Engine B (demo) (prod): 0"                        |
| Group retry does not mention protected cases          | Closed: "Protected cases in this group are skipped."                                               |
| Ticket text hidden, without note and actions          | Closed: text is shown and holds both                                                               |
| Version compare prints nothing for equal versions     | Closed: "No difference found between v2 and v1"                                                    |
| Key search is case-sensitive and silent               | Now stated: "“business key contains” finds only the spelling you typed there." Still 0 for "Order" |
| Suspended case does not say who or when               | Now stated: "This tool has no record of suspending this instance"                                  |
| Refusals do not name who holds the role               | Open, theme 3                                                                                      |
| "Why did this one fail?" cannot be answered           | Open, theme 7                                                                                      |
| Meaning of a retry not visible before the click       | Open, theme 6                                                                                      |

## Task results

### M17, `viewer`

| Task                          | Verdict           | Evidence                                                                                                                                                     |
| ----------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 purpose and state           | yes               | "Find, explain and fix stuck Flowable process instances across engines."; FAILED 21, ACTIVE 197                                                              |
| 2 top failure                 | yes               | `ArithmeticException`, `demoFailingPayment`; 8 + 7 + 1 + 3 instances match `/api/triage`                                                                     |
| 3 stuck and long-running case | yes-with-struggle | Suspended case at "Review order"; waiting case held by `rest-admin` at "Monthly review". Everything was minutes old, and the tester said so. 12 interactions |
| 4 last action                 | yes               | `admin`, `instance-protect`, "done", reason quoted; matches the audit row                                                                                    |
| 5 not allowed                 | yes               | "🔒 Requires RESPONDER — you are VIEWER"                                                                                                                     |
| 6 help                        | yes               | Help button, shortcut list, eight tutorials that "open on GitHub in a new tab"                                                                               |

### M18, `responder`

| Task       | Verdict           | Evidence                                                                                                                                                  |
| ---------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 find     | yes-with-struggle | "Search business keys containing “order”" gave the one failing case, `uxrun-m18-order-1`. "Order" and "ORDER" gave 0. 9 interactions                      |
| 2 orient   | yes               | "STATUS FAILED", "CURRENTLY AT chargePayment", "1 dead-letter job (retries exhausted)"; matches the engine                                                |
| 3 diagnose | yes-with-struggle | "/ by zero"; `amount` 100, `divisor` 0, confirmed. No earlier actions. Why this case and not others: "🔒 No completed run of this definition version"     |
| 4 fix      | yes-with-struggle | Expected 1 job on 1 case, from "retry (1 dead-letter)". The click acted at once, without a confirm step                                                   |
| 5 outcome  | yes-with-struggle | "job failed again Dec 26, 2026, 02:10:08 PM UTC"; audit reads "re-queued · failed again". Confirmed on the engine. The green "✓" line was read as success |
| 6 handover | yes-with-struggle | Note stored; ticket text shown with note, actions and link; no feedback seen for "Copy shift report" (theme 1)                                            |
| 7 save     | **no** (lowered)  | "Failing orders" was saved and came back with one click. No way to remove it was found; the views API still holds it (theme 4)                            |

### M19, `operator`

| Task             | Verdict                  | Evidence                                                                                                                                                 |
| ---------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 group retry    | yes                      | "14 re-queued, 1 skipped: protected, 0 failed" and "4 re-queued, 0 failed"; both match the audit. All failed again, and the tester said so               |
| 2 definition     | yes-with-struggle        | Failing step found. No time data: "sampled 0 of 0 finished instances". "No difference found" is true: the two files are identical                        |
| 3 migration      | refused with role (pass) | "🔒 Requires ADMIN — you are OPERATOR"; the case stayed on version 1                                                                                     |
| 4 timer and task | yes                      | `waitForDue`, due Dec 27, 2026, 02:01:20 PM UTC; "Candidate groups: support-team"                                                                        |
| 5 engine health  | yes                      | "WARN — Instance starts dropped versus the recent reference window."; timer 9, dead-letter 18, 6.8.0                                                     |
| 6 CMMN case      | yes                      | `uxrun-m19-case`, ACTIVE, "Why stuck: 1 dead-letter job on “Failing service”"; matches the engine                                                        |
| 7 diagram        | yes                      | "Charge payment holds a token (active)", "dead-letter job"                                                                                               |
| 8 getting around | yes-with-struggle        | Filter and sort survived going back and reload. The copied links could not be read, so the tester opened the page addresses afresh; both showed the same |

### M20, `admin`

| Task           | Verdict                  | Evidence                                                                                                                          |
| -------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| 1 housekeeping | yes                      | "3 matches.", the three keys listed, `uxrun-m20-keep` not among them; "Finished: 3 deleted, 0 failed." Confirmed. 22 interactions |
| 2 migration    | yes                      | "Inspector pre-check — this is not a Flowable validation"; the case now runs version 2, confirmed on the engine                   |
| 3 access       | refused with role (pass) | "Access needs ACCESS_ADMIN"; no access change was made                                                                            |

## Themes

Following the run instructions, a theme on three or more surfaces is listed before any theme on one surface.
"Code" marks a cause the reconciler read in the source; "browser" marks one it reproduced in the
running app.

1. **Sev2, 3 or more surfaces: copy buttons confirm for 1.5 seconds and say nothing when the copy
   fails.** M18 saw no reaction from "Copy shift report"; M19 saw none from the copy-link buttons.
   Browser: with clipboard access the shift report is copied and the label changes for 1.5 seconds;
   without access the label never changes and no error appears. Code: `CopyButton.tsx` catches the
   error and drops it, and every plain copy button uses it. "copy for ticket" already does it right:
   it shows the text. Which of the two cases the testers met is not known. Not rated Sev1, because
   nothing claims success and no engine state is involved.
2. **Sev3, 4 surfaces: failure counts differ from screen to screen.** The error card says 21, the
   FAILED tile 21, Definitions 9, and the retry dialog 15. All are correct. Checked in `/api/triage`:
   the card counts 19 failed plus 2 retrying cases of one error; the tile counts failed cases of all
   errors, which happens to be 21 too; Definitions counts only the versions shown; the dialog counts
   one engine. Definitions states its scope; M17 and M19 still had to work it out.
3. **Sev3, 3 surfaces: refusals name the role but not who holds it.** Case page, version list and
   `/admin/access`. M19 and M20 could say which role they needed, not whom to ask.
4. **Sev2, 1 surface: a saved view cannot be removed where it is used.** This is the failed task.
   Browser: the home page has "delete view Failing orders"; the Views bar on `/search` has only the
   link. Code: `ViewChips.tsx` renders no delete button and no pointer to the home page.
5. **Sev3, 2 surfaces: messages describe a problem that is not there, or leave out the filter.**
   - Heat: "The model could not be read" on a version without finished runs. Code:
     `DefinitionHeatService` does not try to read the model when the sample is empty, so the sentence
     is false. It invents a fault and hides none, hence Sev3.
   - Jobs: "No jobs in this lane match." Code: the page opens on the `executable` lane, and the text
     does not name it. M17 left the page thinking there was nothing; 18 dead-letter jobs existed on
     engine-a alone.
6. **Sev3, 1 surface: a retry on a dev engine does not say beforehand what it cannot undo.** That
   side effects are not reversible is only in the line after the click. The single click is by design
   on dev, so this is not a guard bypass. The green "✓ Job … moved back" line above "job failed
   again" adds to the confusion.
7. **Sev3, 2 surfaces: "why did this one fail?" is offered but cannot be answered.** Compare tab and
   lock text. True here, since no `demoFailingPayment` case ever completes, but "Completed runs of any
   version" also led to an empty list.
8. **Sev3, 1 surface: a sort by column header is not in the address.** Browser: the header sort does
   reorder the rows and shows an arrow, so the tester's "no effect" was not reproduced. It is lost on
   reload and in a shared link, while the sort of a system view is kept.
9. **Sev3, 1 surface: housekeeping asks for a definition key without naming the engine that causes
   it.** "A definition key is required when a PRODUCTION engine is in scope." M20 had to look the key
   up on another page.
10. **Sev3, 1 surface: the header search needs a second step.** Enter showed a list that M18 took for
    no reaction; M20 also had to click the entry.
11. **Sev4, 1 surface: the shift report files a known failure under the wrong heading.** Browser: a
    retry marked "failed again (instance has a dead-letter job now)" sits under "NEEDS VERIFICATION
    (outcome unknown …)". Found by the reconciler.
12. **Sev4, single reports, not reproduced or minor.** WARN on both engines came from the burst of
    seeded starts and had cleared on both when the reconciler looked; no "Waiting on" line for a
    suspended case; no message after the migration dialog closed; "no reliable self-heal history yet
    (0 of 10 spells observed)" and "Lower bound. Capped or unread engines" were not understood.

## Known-gap evidence

The task asked for six paragraphs on known MUST-v1 gaps. There are none to write: the catalog's
"Known-absent surfaces" section records all the original gaps as built. What this run saw of them:

- **Leak views (R-BAU-02):** M17 quoted "No leaks on any reachable engine", with engine-7 named as
  not checked.
- **Shift report (R-AUD-05):** used by M18; see themes 1 and 11.
- **Attribution caveat (R-AUD-09):** quoted word for word by M17.
- **Protected instances (R-SAFE-05):** M19 read the skipped case correctly; the engine confirms that
  it was not retried.
- **Ticket field (R-AUD-07):** M17 noted an empty Ticket column. Nobody filled it in.
- **Acknowledge, CSV export, "Explain this status"** (R-BAU-01, R-AUD-08, R-L3-01): no evidence.

## Message corpus (R-UXQ-05, R-UXQ-06)

**No Sev1 violation.** 34 messages, 9 tagged confusing.

- **R-UXQ-05, false content:** "The model could not be read, so armed and taken events could not be
  told apart" (theme 5).
- **R-UXQ-05, scope or next step missing:** "No jobs in this lane match."; "A definition key is
  required when a PRODUCTION engine is in scope."; "✓ Job … moved back to the executable queue" on a
  case that failed again.
- **R-UXQ-05, wording:** "the apex authority over the group→scope mapping"; "no reliable self-heal
  history yet (0 of 10 spells observed)"; "Lower bound. Capped or unread engines: engine-a,
  engine-b"; "No ID and no whole business key matches “order” on any reachable engine".
- **"Press ENTER to sort"** was tagged confusing because nothing seemed to happen. In the browser
  check Enter does change the sort.
- **R-UXQ-06:** one violation, the copy confirmation that goes after 1.5 seconds and has no failure
  form (theme 1). No uninvited dialog or stacked banner was reported.

## Ground truth

| Claim                             | Check                                                             | Result  |
| --------------------------------- | ----------------------------------------------------------------- | ------- |
| M18: retried once, failed again   | One audit row by `responder`; new dead-letter job at 14:10:08 UTC | matches |
| M18: note saved                   | Notes API returns it, by `responder`, 14:10:29 UTC                | matches |
| M18: view still saved             | Views API returns "Failing orders" for `responder`                | matches |
| M19: 14 + 4 re-queued, 1 skipped  | Two bulk jobs: 14 ok and 1 skipped_protected; 4 ok                | matches |
| M19: retry did not cure the cases | All six cohort cases hold a new dead-letter job                   | matches |
| M19: could not migrate            | Case on version 1 after the mission, no audit row                 | matches |
| M19: task open to `support-team`  | Only candidate on the engine                                      | matches |
| M20: three deleted, one kept      | Three old keys gone from history; the kept case is there          | matches |
| M20: migrated to version 2        | Engine reports version 2; audit row by `admin`                    | matches |
| M20: no access change             | Mapping equals the snapshot; no audit row                         | matches |

## Protocol violations

The catalog's standard gate wants zero violations behind a pass. The persona pass rule does not name
them, so they are listed here and did not change a verdict.

- **Typed or guessed addresses:** M17 (pages it had seen in the menu), M18 (a fresh search page),
  M19 (an `/instance/` address that does not exist, a sort in the address), M20 (`/housekeeping`,
  which does not exist, and the access page after its menu item was locked).
- **Page JavaScript:** M17 read page text with `browser_evaluate`.
- **Interaction limit of 15:** M20 task 1 used 22.
- No mutating action was sent twice.

## Environment and staging

- **M19's group retry reached beyond its own cases:** 10 more on engine-a and 2 on engine-b, because
  it covers the whole error class. This is what the brief asks for.
- **No long-running case for M17 task 3, and no completed `demoFailingPayment` case.** The seed
  cannot support the "long time", "where they spend their time" and "similar ones did not" questions.
- **The two versions of `demoFailingPayment` are identical**, so M19 task 2 could not test whether the
  compare tab finds a real difference.
- **The access mapping is file-pinned** (the proposals API answers 409). Even an access-admin could
  not have made the M20 task 3 change here, so the second-person step has no evidence.
- **engine-legacy is not in the BFF registry.** `GET /api/engines` lists engine-7, engine-a and
  engine-b only. The legacy-only id exists on the engine, but the BFF answers 404 for it. Missions
  that need engine-legacy in the UI, including M6's read-only part, will not work as written. The
  registry was not changed.
- **engine-7 is registered but disabled**, although it answers on :8083. It cannot be used in the UI.
- **M6's read-only flip was not staged**, neither on engine-legacy nor on a scratch entry.
- **Placeholders not filled**, because they were not part of this staging task: INCIDENT_CLASS,
  SCRATCH_URL, RUN_ID, ATTN_HIGH_CLASS, ATTN_LOW_CLASS, HEAL_CLASS, LEDGER_CLASS. No persona mission
  uses them.
- **State left behind:** the saved view "Failing orders" of `responder` (delete it on the home page
  before the next run), the M18 note, the three deletes and the migration. The reconciler's browser
  checks only read, sorted and copied.

## Notes on `results.jsonl`

51 rows, one per goal arc and mission. Two arcs were added to the COVERS lists because a task
tested them: R-SEM-04/e in M18 and R-NFR-06 in M19. 16 rows carry the verdict `not-exercised`, which is not
in the catalog's schema; the earlier runs today used it too. It means that the mission lists the goal
but the tester did nothing that tests it, so 23 of 24 tasks does not cover those goals. `snapshots`
is null because the testers did not report it. Goal verdicts can differ from task verdicts.
