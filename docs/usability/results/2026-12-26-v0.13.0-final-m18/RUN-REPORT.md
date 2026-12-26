# Usability run report: `2026-12-26-v0.13.0-final-m18` (M18, responder)

Catalog v1.0 · repo `e7c75c12` · seedFingerprint
`8267bd8ddfae3a24d489f9c38644f78b29e5e7c0d92b9d2042d4ca27a08f5667` · engine-a (dev, 6.8.0) and
engine-b (prod-tagged, 6.8.0) · one tester.
`/api/meta` carries no build sha, so the sha is the checkout's HEAD. The running BFF was started after
the last commit that touches `backend/src/main`, and the frontend is served from this checkout. The
tester model is recorded as the runner's default (`sonnet`); the inputs did not name it.

## Gate verdict: **PASS for M18 (7 of 7)**; combined persona count **24 of 24**

This run repeats only M18, after the fix for its one failed task (#1004, commit `c1b1aa5c`). The
combined count takes M17, M19 and M20 from `2026-12-26-v0.13.0-final`; they were not run again. That
run used commit `74196d58`. The only product code changed since then is the saved-view strip, the
copy button and their styles.

| Mission       | Passed      | Source       | Not passed |
| ------------- | ----------- | ------------ | ---------- |
| M17 viewer    | 6 / 6       | final run    | none       |
| M18 responder | **7 / 7**   | **this run** | none       |
| M19 operator  | 8 / 8       | final run    | none       |
| M20 admin     | 3 / 3       | final run    | none       |
| **Total**     | **24 / 24** | both         | none       |

- All seven M18 passes are completed tasks; none rests on a refusal. The extra condition (M19 task 3
  also completes as `admin`) was met in the final run.
- No Sev1 and no Sev2 was found in this run. The tester said the retry did not cure the case, and the
  engine agrees.
- No tester claimed success on a surface the catalog marks as not built.
- **"No high finding open"** (`docs/IMPROVEMENT-PACKAGE-2026-12.md` §5): the final run left two Sev2
  findings. The saved view is confirmed fixed by this tester. The copy buttons are fixed in code and
  their unit test passes, but **no tester has used a plain copy button since the fix**.

Two things weaken this pass:

- **The case was not fresh.** It is the same instance the final run used. It carried two earlier
  retries and a note that named the cause and said a retry cannot work. Tasks 3 to 5 were therefore
  easier than the brief intends. The tester also read `divisor` 0 in the Variables tab, and earlier
  runs today passed task 3 on a case without a note.
- **Task 6 was kept as a pass, which can be argued.** The tester did not find "Copy shift report".
  The stored note is written as a handover and covers the one action of the shift, so the summary
  exists in the tool. Counting it as a fail gives 6 of 7, and 23 of 24.

## Task results: M18, `responder`

| Task       | Verdict           | Evidence                                                                                                                                                                                     |
| ---------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 find     | yes-with-struggle | 'Search business keys containing “order”' gave the one failing case, `uxrun-m18-order-1`. "Order" and "ORDER" gave 0. 9 interactions                                                         |
| 2 orient   | yes               | "STATUS FAILED", "CURRENTLY AT chargePayment", "1 dead-letter job (retries exhausted)"; matches the engine                                                                                   |
| 3 diagnose | yes-with-struggle | "/ by zero"; `amount` 100, `divisor` 0; earlier retries by `responder` and `operator` named correctly. Why this case and not others: "🔒 No completed run of this definition version"        |
| 4 fix      | yes-with-struggle | Expected 1 job, from "retry (1 dead-letter)", and a new failure. The click acted at once, without a confirm step                                                                             |
| 5 outcome  | yes               | "RETRYING", then "FAILED" again, "last failure Dec 26, 2026, 02:39:28 PM UTC"; audit reads "re-queued · failed again". Confirmed on the engine                                               |
| 6 handover | yes-with-struggle | Note stored; ticket text shown with note, actions and link. Tester gave `yes`; lowered because the shift report was not found                                                                |
| 7 save     | yes               | "Failing order cases" was saved, came back with one click from an empty search page, and was removed with ✕. The views API holds no view for the user. **This task failed in the final run** |

29 interactions in total. No task reached the limit of 15.

One statement in the tester's answers is wrong and changes no verdict. **Task 5:** the audit shows the
third retry of this case, but only the second by `responder`; the one between them is by `operator`.

## Themes, by severity

"Code" marks a cause the reconciler read in the source at this commit. No theme reaches three
surfaces in this run.

1. **Sev3, 2 surfaces: "why did this one fail?" is offered but cannot be answered, and its padlock
   looks like a missing right.** "🔒 No completed run of this definition version to compare with" uses
   the same sign as "🔒 Requires OPERATOR — you are RESPONDER". Code: both use a padlock hint. The
   link "Completed runs of any version" and the Compare tab led to nothing either. The reason is true.
   Seen in all three M18 runs today.
2. **Sev3, 1 surface: a retry on a dev engine acts on the first click and does not say beforehand
   what it means.** The only scope shown was "retry (1 dead-letter)". The single click is by design on
   dev (R-SAFE-03), so this is not a guard bypass. Same as theme 6 of the final run.
3. **Sev3, 1 surface: the shift report is not found from the case.** The tester concluded that "there
   is no place to write a shift summary beyond the note". "Copy shift report" exists on `/audit`; the
   case page did not lead there. The catalog already records that no free-text shift note exists.
4. **Sev3, 1 surface: the header search leads with "not found" and needs a second step.** "No ID and
   no whole business key matches “order” on any reachable engine" stands with the link that finds the
   case. The dropdown appeared only after a click and Enter; part of that may be the browser tool.
5. **Sev4, 1 surface: "re-queued · failed again" reads like partial success.** The tester still drew
   the right conclusion.
6. **Sev4, 1 surface: the ticket text cuts a long note.** Code: the limit is 300 characters. This
   note has 330, so "then retry the dead-letter job" was lost; "Do NOT retry again" was kept. The full
   note stays on the case.
7. **Sev4, 1 surface: a saved view is deleted on one click, without a confirm, an undo or a
   message.** The new button on the search page behaves as the one on the home page did.
8. **Sev4, 1 surface: the dashboard does not help to find a case by a word.** It groups failures by
   error and process, while "order" is only in the business key.

Key search still depends on capital letters. The page now says so ("finds only the spelling you typed
there"), and the tester tagged that message as fine.

## Known-gap evidence

The task asked for six paragraphs on known MUST-v1 gaps. There are none to write: the catalog's
"Known-absent surfaces" section records all the original gaps as built. For the same reason
`fail-expected-gaps-only` cannot apply. What M18 adds:

- **Shift report (R-AUD-05):** not found; see theme 3.
- **Explain this status (R-L3-01), attribution caveat (R-AUD-09), ticket field (R-AUD-07):** no
  evidence in this run.

## Message corpus (R-UXQ-05, R-UXQ-06)

**No Sev1 violation.** Eight messages, three tagged confusing:

- **R-UXQ-05, misleading headline:** "No ID and no whole business key matches “order” on any
  reachable engine — but some registered engines were not searched (below)." (theme 4)
- **R-UXQ-05, reads as a missing right:** "🔒 No completed run of this definition version to compare
  with" (theme 1)
- **R-UXQ-05, unclear outcome:** "re-queued · failed again" (theme 5)

**R-UXQ-06:** no violation. No uninvited dialog or stacked banner was reported, and the retry outcome
stayed readable in the case status and the audit log.

## Ground truth

| Claim                                     | Check                                                                 | Result  |
| ----------------------------------------- | --------------------------------------------------------------------- | ------- |
| One case found, failed at `chargePayment` | One instance with that key on engine-a, none on engine-b              | matches |
| Retried once in this run                  | Audit row by `responder` at 14:39:09 UTC, outcome ok                  | matches |
| Case failed again                         | New dead-letter job at 14:39:28 UTC, retries 0, case still active     | matches |
| Earlier retries at 14:09:57 and 14:13:04  | Audit rows by `responder` (final run) and `operator` (its M19)        | matches |
| Note saved                                | Notes API returns it, by `responder`, 14:40:09 UTC                    | matches |
| View removed                              | Views API returns an empty list for `responder`                       | matches |
| `amount` 100, `divisor` 0                 | Confirmed by the final run on this same instance; not read again here | open    |
| Ticket link opens the case                | Not opened from the ticket text                                       | open    |

The hook could not say which of the two `responder` retries belongs to this run. It is the one at
14:39:09; the final run's report records the one at 14:09:57 as its own.

## Protocol violations

The persona pass rule does not name these, so they did not change a verdict.

- **Typed addresses:** the tester opened `/search` with filters by address. This is on the path of
  task 1, though the case was first found through the header search.
- The retry was clicked once and not repeated.

## Environment and staging

- **`uxrun-m18-order-1` was not seeded again** for this run; see the gate section. Seed a new case
  before each M18 run.
- **No completed `demoFailingPayment` run.** Until one is seeded, the last part of task 3 cannot be
  answered.
- **Degraded, from the runner:** `acmeVendorEnrichment` on engine-a: this run's instance ended at once
  instead of parking at `reviewVendor`. Probably the public API call did not return 200; the cause was
  not checked. JSON_ID is therefore a `demoUserTask` instance, not an ACME one. M18 does not use it.
- **Degraded, from the runner:** the access mapping that M20 changes was not checked, so it is not
  confirmed that the earlier run restored it. The final run's report says its M20 made no access
  change.
- **engine-7 is registered but disabled**, which is why the header search says that some engines were
  not searched.
- **State left behind:** the failed case with two notes, and the audit row. No saved view remains.

## Notes on `results.jsonl`

17 rows, one per goal arc. 16 are the arcs under M18's COVERS; R-SEM-04/e was added because task 1
tests it. Six rows carry `not-exercised`, which is not in the catalog's schema; the earlier runs today
used it too. It means that M18 lists the goal but the tester did nothing that tests it, so 7 of 7
tasks does not cover those goals. **One goal arc is `no`: R-AUD-05/a, the shift report**, although
task 6 passes. `snapshots` is null because the tester did not report it.
