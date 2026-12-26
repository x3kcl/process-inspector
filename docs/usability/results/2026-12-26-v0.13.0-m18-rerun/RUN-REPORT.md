# Usability run report: `2026-12-26-v0.13.0-m18-rerun` (M18, responder)

Catalog v1.0 · repo `d8a4f8b4`, with uncommitted edits to the harness only (`docker/seed.sh`,
`.claude/workflows/usability-run.js`, `MISSIONS.md`) · seedFingerprint
`fdebc7d0efcf0662bec7f719c41784548ecbcb5fad6d91f3a57b9b0fc420caf9` · engine-a (dev, 6.8.0) and
engine-b (prod-tagged, 6.8.0) · one tester.
`/api/meta` carries no build sha, so the sha is the checkout's HEAD; the running jar was built three
minutes after that commit. The tester model is recorded as the runner's default (`sonnet`); the
inputs did not name it.

## Gate verdict: **PASS for M18 (7 of 7)**; the persona release gate is still **not met (22 of 24)**

This run repeats only M18, which the first persona run could not test because its seed held no
failing "order" case. It cannot clear the release gate alone. The count below takes M17, M19 and
M20 from `2026-12-26-v0.13.0-personas`; they were not run again.

| Mission       | Passed      | Source        | Not passed                                                    |
| ------------- | ----------- | ------------- | ------------------------------------------------------------- |
| M17 viewer    | 6 / 6       | first run     | none                                                          |
| M18 responder | **7 / 7**   | **this run**  | none                                                          |
| M19 operator  | 6 / 8       | first run     | task 4 (who could take a task), task 6 (find a case instance) |
| M20 admin     | 3 / 3       | first run     | none                                                          |
| **Total**     | **22 / 24** | both together | 2 product failures, both in M19                               |

- All seven M18 passes are completed tasks; none rests on a refusal.
- No Sev1 was found. Nothing the tester claimed as fixed is contradicted by the engine: the tester
  said the retry did not cure the case, and it did not.
- No tester claimed success on a surface the catalog marks as not built.
- To meet the gate, the two M19 tasks need a product fix and a re-run. The Sev2 findings of both
  runs are also open, and the exit criteria in `docs/IMPROVEMENT-PACKAGE-2026-12.md` §5 allow no
  high finding to stay open.

One grading call could be argued. **Task 6 was kept as a pass.** The note is on the case and the
ticket text was copied, but the shift summary was written by hand in the tester's answer. The tester
did not use or mention "Copy shift report" on the audit page. Counting that as a fail gives 6 of 7,
and 21 of 24.

## Task results: M18, `responder`

| Task       | Verdict           | Evidence                                                                                                                                                                             |
| ---------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 find     | yes-with-struggle | Header box said "not found", but offered 'Search business keys containing “order”', which gave the one failing case, `uxrun-m18-order-1`. "ORDER" and "Order" gave 0. 9 interactions |
| 2 orient   | yes               | "FAILED", "Currently at chargePayment", "1 dead-letter job (retries exhausted)", read in one step. Matches the engine                                                                |
| 3 diagnose | yes-with-struggle | "/ by zero"; `amount` 100, `divisor` 0, both confirmed on the engine. No earlier actions or notes. Why this case and not others: the tool had nothing to compare with, and said so   |
| 4 fix      | yes-with-struggle | "retry moves it back to executable", "1 dead-letter". The tester expected a confirm step; the click acted at once                                                                    |
| 5 outcome  | yes               | Outcome line, then "RETRYING", then "FAILED" again. Audit reads `responder`, `retry-job`, "re-queued". Confirmed by engine and audit row                                             |
| 6 handover | yes-with-struggle | Note saved, "Copied ✓". The tester could not see what was copied                                                                                                                     |
| 7 save     | yes               | View "Failing orders m18" saved, opened from the dashboard with one click, returned the case, then deleted. No saved view is left for the user                                       |

31 interactions in total. No task reached the limit of 15.

Three statements in the tester's answers are wrong. None changes a verdict:

- **Task 3:** the 28 instances with this error are not all `demoFailingPayment`. 24 are; 4 are
  `demoFailingRetry`, which are still retrying.
- **Task 5:** "reason shown only under a payload toggle". The audit row has no reason; a retry does
  not ask for one.
- **Task 5:** the case failed again about 11 seconds after the retry, not about 40. The tester
  noticed it later.

## Themes, by severity

"Code" marks a cause the reconciler read in the source at this commit. No theme reaches three
surfaces in this run.

1. **Sev2, 2 surfaces: business-key search is case-sensitive and does not say so.** The header box's
   key link and the search page both give "0 instances" for "Order" while "order" finds the case.
   An on-call engineer who types the word as a customer wrote it is told there is nothing. The
   engine query is the source: the same key pattern with a capital letter returns 0 on engine-a.
   Error-text search ignores case, so the behaviour also differs inside one form. The first run
   found the same kind of silence in housekeeping, which matches keys exactly (its theme 6).
2. **Sev2, 1 surface here: the audit log still reads "re-queued" after the retry has failed again.**
   The tester had to go back to the case to learn the result. Same cause as theme 3 of the first
   run, which counted 3 surfaces. Code: `refailedRetries.ts` already checks whether the case is in
   dead-letter again, but only the copied shift report uses the answer; the grid does not.
3. **Sev3, 2 surfaces: before a retry, its meaning is only in a hover text.** The banner button
   "Retry failed job" and the button in the Errors & Jobs tab show no visible hint that the job's
   side effects cannot be undone. The tester read that only afterwards, in the outcome line. The
   single click itself is by design on a dev engine (SPEC §5.0), and code gives a retry on a prod
   engine a two-step confirm, so this is not a guard bypass. SPEC §5.0 says "a hover title is not a
   badge", so the missing badge looks like a gap against the spec. The prod path was not tested.
4. **Sev3, 1 surface: the header box leads with "not found" when a match exists.** "“order” was not
   found on any reachable engine" is about exact ids and keys, but does not say that. The link that
   finds the case sits below it, beside two definitions that do not lead to it.
5. **Sev3, 2 surfaces: "why did this one fail?" is offered but cannot be answered.** The button
   "Compare with a sibling" is locked, and the Compare tab asks for the id of a good run. The reason
   is true: engine-a has no completed run of this process in any version. Code: both places also
   link to "Completed runs of any version", which would have been empty here; the tester did not
   mention them.
6. **Sev3, 1 surface: "copy for ticket" does not show what it copies.** Code: the text holds the
   case id, definition and version, status, business key, error, failure time and link. It leaves
   out the latest note and the actions taken, which catalog goal R-AUD-06/a asks for. After this
   mission a ticket would not mention the retry or the "do not retry" note.
7. **Sev4, 1 surface: a saved view is deleted without a confirm or an undo.** An entry for the same
   filter then appears nearby. The tester took it for a recent search.

## Known-gap evidence

The task asked for six paragraphs on known MUST-v1 gaps. There are none to write: the catalog's
"Known-absent surfaces" section records all the original gaps as built. What M18 adds:

- **Attribution caveat (R-AUD-09)** was quoted word for word.
- **Explain this status (R-L3-01)** was seen on the status chip but not opened.
- **Shift report (R-AUD-05)** was not used, although the brief asked for a shift summary.
- **Ticket field (R-AUD-07)** was not met.

## Message corpus (R-UXQ-05, R-UXQ-06)

**No Sev1 violation.** Nine messages, two tagged confusing:

- **R-UXQ-05, misleading headline:** "“order” was not found on any reachable engine — but some
  registered engines were not searched (below)." (theme 4)
- **R-UXQ-05, no next step in the lock text:** "🔒 No completed run of this definition version to
  compare with" (theme 5)

The seven tagged fine include the retry outcome line, "🔒 Requires OPERATOR — you are RESPONDER" and
the empty states for notes and actions.

**R-UXQ-06:** no uninvited dialog or stacked banner was reported. The retry outcome also stayed
readable in the case status and the audit log.

## Ground truth

| Claim                                     | Check                                                                         | Result  |
| ----------------------------------------- | ----------------------------------------------------------------------------- | ------- |
| One case found, failed at `chargePayment` | One instance with that key on engine-a, none on engine-b                      | matches |
| `amount` 100, `divisor` 0                 | Engine variables                                                              | matches |
| Retry accepted at 12:41:24 UTC            | One audit row by `responder`: `retry-job`, outcome ok                         | matches |
| Case failed again                         | New dead-letter job at 12:41:36 UTC, retries 0, case still active             | matches |
| Nothing else changed                      | No other audited action by `responder`                                        | matches |
| Note saved                                | Note by `responder` at 12:41:41 UTC, with the cause and "Do not retry again"  | matches |
| View removed                              | No saved view left for the user                                               | matches |
| Ticket text                               | Clipboard not readable; content known from code only, link not opened from it | open    |

## Protocol violations

The persona pass rule does not name these, and neither is part of a path that led to a pass.

- **Hand-edited URL:** task 1, to try "ORDER" and "Order".
- **Clipboard read from the page:** tried in task 6 and denied by the browser.

The retry was clicked once and not repeated.

## Environment and staging

- **The seed problem of the first run is fixed.** The failing case now carries the word "order".
  The run protocol asks for one re-stage and re-run after a blocked mission; this is it.
- **No good run to compare with.** Seed one completed `demoFailingPayment` run (divisor not 0) on the
  same version, or the last part of task 3 can never be answered.
- **engine-7 is in the registry but disabled**, although it answers on :8083. This is why the header
  box says that some registered engines were not searched.
- **engine-legacy is not in the BFF registry**, so the tool cannot search it. M18 does not need it.
- **State left behind:** the case `uxrun-m18-order-1` (failed, with the tester's note) and the audit
  row.

## Notes on `results.jsonl`

17 rows, one per goal arc. 16 are the arcs under M18's COVERS; R-SEM-04/e (find a case from a symptom,
without an id) was added because task 1 tests exactly that. Eight rows carry `not-exercised`, which
is not in the catalog's schema; the first run used it too. It means that M18 lists the goal but the
tester did nothing that tests it, so a 7 of 7 task score does not cover those goals. `snapshots` is
null because the tester did not report it.
