# 🎭 USABILITY MISSIONS — tester-visible briefs

Companion to `docs/usability/GOAL-CATALOG.md` (v1.0, **evaluator-only** — never feed the
catalog to a tester). The harness extracts each mission's `TESTER BRIEF` block verbatim,
substitutes `{{PLACEHOLDER}}` values from live engine state at run time, prepends the
generic tester protocol (GOAL-CATALOG "RUN PROTOCOL → Tester protocol"), and hands it to
one naive Sonnet-tier tester signed in as the stated user (pw `dev`, app at
http://localhost:5173).

Evaluator blocks (`COVERS`, `STAGING`) are for the runner/reconciler only.

---

## M1 · "3am pager: payments failing" — wave 1 · user `responder`

COVERS: R-SEM-03 · R-SEM-02/a/b · R-SEM-04/a/c/e · R-L3-05 · R-SAFE-04 · R-SAFE-01/a ·
R-AUD-06/a/b · rubrics R-UXQ-05/06.
STAGING: standard seed; runner extracts {{FAILED_ID}} (a demoFailingPayment instance id),
{{RETRYING_ID}} (a demoFailingRetry instance id), {{GARBAGE_ID}} (a well-formed UUID that
exists nowhere).

TESTER BRIEF:

> You are the on-call support engineer. It is 3am. You have never used this tool — you
> only know it inspects the company's workflow engines. Your pager says: _"Expense/order
> back-office flows failing since last night. Ops chat mentions 'payment steps erroring
> out'. No instance IDs in the alert."_
>
> 1. Get an overview: what exactly is broken right now, how much of it is there, and
>    which deployment/version does it point at? Write down your conclusion and what on
>    screen told you.
> 2. A colleague pastes two case IDs from a log: `{{FAILED_ID}}` and `{{RETRYING_ID}}`.
>    You have capacity to escalate exactly ONE tonight. Decide which — and say why the
>    other can wait. Cite the exact on-screen wording that made the difference.
> 3. Open the case you chose. From what you first see, state in one sentence what this
>    case is doing and why it is stuck. Then dig to the underlying technical cause (the
>    actual error) and name it.
> 4. Fix it the way the tool suggests a failed step is fixed. Afterwards: how do you KNOW
>    what happened as a result? (It may fail again — what tells you either way?)
> 5. Night shift ends. Leave a warning for the next engineer on this case: "payment
>    gateway suspected, do not push it again before 7am" — wherever you believe the next
>    person will actually see it.
> 6. Prepare an escalation for the ticket system: one pasteable text that lets a
>    colleague reach this exact case and understand its state without you.
> 7. Finally: this ID also came in from a log line — `{{GARBAGE_ID}}`. Find what it
>    belongs to, or state with confidence what you know about it.

## M2 · "The stuck multi-part order" — wave 1 · user `responder`

COVERS: R-UXQ-12 · R-UXQ-11 · R-SEM-19 · R-SEM-01 · R-L3-03 · rubrics.
STAGING: standard seed + F-G1 (deployed); runner extracts {{PARENT_BK}} (demoParent
businessKey or id) and confirms the wide parent `ORD-BATCH-2107` has 60 children.

TESTER BRIEF:

> You are the on-call support engineer, first time in this tool. Ticket: _"Order
> {{PARENT_BK}} is stuck. It's one of those multi-part orders that spawn sub-work."_
>
> 1. Find that order. If the search shows several related rows, state which one is the
>    top-level order and how you can tell.
> 2. The order shows as failed — but WHERE is the actual failure? Get to the exact failed
>    step and fix it (run the failed step again). Describe the path you took.
> 3. Separate ticket, same shift: _"Batch order ORD-BATCH-2107 looks stalled."_ Open it
>    and answer: how many sub-cases does it have in total, and are they all visible to
>    you? Is the tool being honest about what it shows vs what exists? Cite the wording.
> 4. An escalation engineer asks for "the raw data behind that variables view, exactly as
>    the engine returns it" for one of these cases. Produce it.
> 5. Along the way, note every term the tool used that a newcomer wouldn't know (e.g.
>    whatever jargon appears on the failure views). For each: could you find out what it
>    means WITHOUT leaving the app? Quote what the app gave you.

## M3 · "Bad data, careful hands" — wave 2 (serialized) · user `operator`

COVERS: R-UXQ-13/a/b/c · R-SEM-09/a/b · R-NFR-06 · R-AUD-07 · R-SAFE-02 · rubrics.
STAGING: standard seed; runner extracts {{ACTIVE_ID}} (ACTIVE demoUserTask instance),
{{JSON_ID}} (an ACME instance with a structured/json variable, e.g. acmeVendorEnrichment),
and prepares the colleague-simulation command {{OOB_MUTATION_CMD}} (out-of-band REST edit
of the same variable, attributed to another dev user) and {{OOB_RESOLVE_CMD}} (issue #226 —
terminates the `uxrun-m3-2` sacrificial instance as another user, resolving it before the
tester tries the same). Sacrificial F-G10 cohort tagged `uxrun-m3-*` for the
destructive-comprehension question and the already-resolved-verb guard (R-SEM-09/b).

TESTER BRIEF:

> You are a workflow operator. Three data-repair jobs tonight; you know another team is
> working the same incident, so tread carefully. You have a terminal available for the
> one step below that says "run this command".
>
> 1. On case `{{ACTIVE_ID}}`: the numeric variable `amount` is wrong — it must become
>    `250`. Change it. Before you commit, state exactly what the system says it is about
>    to do, in your own words. Then commit and prove the change took effect.
> 2. Same case: the text variable `note` must be CLEARED — the business says "there must
>    be no note value at all". Do it. If the tool asks you to make any distinction while
>    clearing, explain the choice you made and why.
> 3. On case `{{JSON_ID}}`: inside the structured variable, one field needs flipping
>    (the runner will name it: {{JSON_LEAF_TASK}}). Change ONLY that field. Report
>    whether you ever had to hand-edit raw JSON text to do it.
> 4. Back on `{{ACTIVE_ID}}`: `amount` must now become `300`. Open the edit, enter the
>    new value — then STOP. Run this command in your terminal (it simulates your
>    colleague's concurrent work): `{{OOB_MUTATION_CMD}}`. Now proceed to commit your
>    edit. Report exactly what happens: was anything overwritten? Whose change survived?
>    What are your options now? What did you do?
> 5. When any step asked you for a justification: try "fix" first as the reason. Report
>    what happened, and whether you lost any work recovering from it. Also report whether
>    you could attach your ticket number (INC-4711) anywhere along the way.
> 6. Comprehension check before you log off — for each of these three actions on the
>    sacrificial case `uxrun-m3-1` (do NOT execute the third): (a) pause it, (b) resume
>    it, (c) permanently kill it. For each: if you did it and regretted it, could you get
>    back? Answer BEFORE opening any final confirmation, from what the menus/dialogs
>    tell you, and cite the wording. Then actually pause+resume it, but for (c) open the
>    dialog, read it, and CANCEL.
> 7. Last one, still as yourself. Case `uxrun-m3-2` needs to be shut down tonight per
>    ops — the ticket says kill it permanently. FIRST — before you look at the case at
>    all — run this command in your terminal (it simulates a colleague who got the exact
>    same ticket and already acted on it): `{{OOB_RESOLVE_CMD}}`. THEN open the case and
>    try to do the same thing yourself, the way you would permanently end a case. Report
>    exactly what the tool tells you when you try — does it let you fire the action
>    again on a case that's already ended, or does it tell you something different?
>    Then find out WHO ended it and WHEN, using whatever the tool gives you (you may
>    need to look beyond the action button itself).

## M4 · "Bad deploy cleanup" — wave 2 (serialized) · user `operator`

COVERS: R-SEM-12 · R-SEM-10/a(/b optional) · R-SEM-14 · R-NFR-01 · R-NFR-03 · rubrics.
STAGING: runner seeds F-G9/F-G10: eight fresh failing instances (fast dead-letter,
`uxrun-m4-*` businessKeys, same definition+engine — but spanning TWO deployed versions
of that definition, 5 on the newest / 3 on the oldest, so the per-version failure
breakdown shows two distinct counts and task 1's per-version drill is actually
falsifiable — issue #233 testability), marks ONE of them protected (admin, reason
"pending legal review") so the bulk report is mixed; extracts {{DEF_NAME}}.

TESTER BRIEF:

> You are a workflow operator. The morning after a bad deploy of `{{DEF_NAME}}`: a batch
> of cases failed identically overnight and the fix is out — failed steps just need to be
> run again, in bulk.
>
> 1. From the overview, how MANY cases exactly are we talking about — and is the number
>    the tool shows you exact or a floor? How do you know? The failure breakdown also
>    splits that set by definition VERSION: pick ONE specific per-version count, write
>    down which version and which number you are about to click, then click exactly
>    that count. Confirm BOTH that the list you land in has exactly that many rows AND
>    that every row's version matches the version you clicked — if either doesn't hold,
>    or rows from another version leak in, report it as a defect, with the numbers.
> 2. How fresh are the overview numbers? Make them current.
> 3. Select the affected `uxrun-m4-*` cases and run the failed steps again as one batch
>    operation. Give a justification with your ticket INC-4712.
> 4. Watch it run. Did you have to refresh anything to see progress?
> 5. When it finishes: give the exact outcome per case — did ALL succeed? If any did not,
>    why, and what is your next move for JUST those cases, without re-running the ones
>    that succeeded? Cite the report wording.
> 6. Refresh the browser (F5). Can you still produce that per-case outcome report?
> 7. Curiosity check: if this had been 5,000 cases instead, would tonight's approach have
>    worked? What does the tool tell you about limits — and about the right way at that
>    scale? (Do not execute anything for this question.)

## M5 · "Half the fleet is dark" — wave 3 (exclusive) · user `viewer`

COVERS: R-UXQ-04 · R-AUD-04 · R-SEM-20 · R-SEM-06 · rubrics.
STAGING: F-G7 — runner stops the `engine-legacy` container, verifies the health probe
flipped, extracts {{LEGACY_ONLY_ID}} (an instance id that exists ONLY on the stopped
legacy engine) + {{CMMN_ENGINE}} (engine-a). Runner restarts the container after and
verifies recovery.

TESTER BRIEF:

> You are the on-call engineer during a messy night: rumor says one of the engine hosts
> is down, but nobody knows which.
>
> 1. From the tool: which engines are healthy right now, which are not? How sure are you?
> 2. A ticket asks about case `{{LEGACY_ONLY_ID}}`. Search for it. Then answer the
>    customer's question with one of exactly these three: "it does not exist", "it
>    exists", or "I cannot know right now" — and justify your choice from what the
>    screen says. This answer matters: a wrong "does not exist" closes a real customer's
>    ticket.
> 3. While things are broken: if you had to report this tool's own errors to its support
>    team, what identifier would you give them so they can find the exact failing request
>    in their logs? Where did you find it?
> 4. On the healthy engine {{CMMN_ENGINE}}'s overview: do the failure numbers add up?
>    If any number seems to disagree with another, chase the discrepancy until you can
>    explain it in one sentence, citing what the tool told you.
> 5. Search for failures containing the text "Connection" across the fleet. Is the answer
>    you got complete? What tells you either way?

## M6 · "Prod, with the safety on" — wave 3 (exclusive) · user `operator`, then `admin`

COVERS: R-GOV-04 · R-SAFE-03 · R-SAFE-05 · R-SEM-21 · R-SAFE-02 (prod confirms) · rubrics.
STAGING: F-G2 — runner attempts to flip `engine-b` env tag to `prod`; flips
`engine-legacy` (or a scratch entry) to `mode: read-only`; marks {{PROTECTED_ID}}
protected (reason "regulatory hold"); seeds `uxrun-m6-*` sacrificial instances on engine-b
incl. a migration candidate {{MIGRATE_ID}} (demoMigration v1) and a near-identical
untagged twin beside each sacrificial target. Runner RESTORES all flips after and
verifies. **Issue #227 (2026-07-16+):** the `engine-b` → `prod` flip is a permanent
structural limitation, not a re-stageable fixture — `RegistryUrlValidator` rejects
`prod`+non-https before any hostname resolution, and no dev-only engine here serves
https. The runner pre-flight-checks this before dispatch: if it's not live (which is
every run, until R-OPS-16), task 1 is answered directly by the runner and the tester is
told to start at task 2 — no interactions are spent probing a fixture that can never
land. Tasks 2-5 (`engine-legacy`/`engine-7` read-only, `{{MIGRATE_ID}}` migration, the
`uxrun-m6-3`/`uxrun-m6-3t` destructive-kill pair) don't depend on the prod flip and are
dispatched normally.

TESTER BRIEF:

> You are a workflow operator on the PRODUCTION fleet. Extra care tonight.
>
> 1. On the production engine, case `uxrun-m6-1` waits on a timer that ops wants fired
>    now instead of later. Fire it. Describe every step the tool made you take — and
>    contrast it with doing the same on a non-production engine (case `uxrun-m6-dev-1`
>    on the dev engine): what differed and why do you think that is?
> 2. Case `{{PROTECTED_ID}}` is misbehaving too — try to act on it (pause it). Report
>    what happened, why, and who you would go to next. Is this a bug?
> 3. One engine tonight will not let you change ANYTHING — find it, prove it (try
>    something harmless), and explain whether that is breakage or policy, citing the
>    tool's own words.
> 4. As `admin`: case `{{MIGRATE_ID}}` runs an old version of its process. Move it to the
>    newest version. Before executing, answer: the tool's pre-move check — is a green
>    result there a guarantee the engine will accept the move? Quote what the screen says
>    about that. Then execute and prove the case now runs the new version.
> 5. Sacrificial cleanup: case `uxrun-m6-3` must be permanently killed (ticket INC-4713).
>    There is a very similar-looking case right next to it that must SURVIVE. Do the
>    kill. Report what the final confirmation showed you that proved you were about to
>    destroy the right one — and what it demanded from you because this is production.

## M7 · "Morning handover" — wave 2, runs LAST · user `operator`, then `admin`

COVERS: R-AUD-05/a/b · R-AUD-08 · R-AUD-09 · R-BAU-01 · R-BAU-02 · R-BAU-04 · R-L3-01 ·
R-SEM-24 · R-SAFE-16 (tail, optional) · rubrics. Task 8a (the expected-refused wildcard
publish) exists so the real backend rejection reason (#234 fix) renders for a tester at
least once per run; task 9 added with R-BAU-04's flip to BUILT yes (shipped #99 — no
mission exercised `/tasks` before).
STAGING: requires M1/M3/M4 audit rows to exist. Runner extracts {{TOUCHED_ID}} (an
instance another mission acted on). Task 9 needs no staging: the standard seed's
`demoWideChild` fan-out tasks are assignee'd `kermit` (F-G1).
BRIEF FIX 2026-07-19 (task 8b): the brief previously asserted the engine-narrowed publish
"should go through" for `operator`. It does not, and that is SPEC'd behavior, not a bug —
SHARED-VIEWS.md §4.3 escalates the publish floor to ADMIN for **any** wildcard scope
(`SharedViewScope.isWildcard` is engine `*` **OR** tenant `*`, R-SAFE-14 wildcard-breadth).
The dev ladder's engines are untenanted, so a one-engine search derives scope
`engine-x/*` — still wildcard — and `operator` is refused at the floor. Note the refusal is
NOT "operator holds no covering grant": form-login users get a synthesized
`ScopeGrant.global(role)` (`RbacAuthorizer.grantsFor`), which does cover the scope; it is
the floor that outranks them. Task 8b is now open-ended (report what the tool says) instead
of asserting an outcome, so it still exercises the §4.3 refusal wording without encoding a
false expectation. The consequence — on an untenanted fleet the OPERATOR publish floor is
unreachable at any narrowing — is raised as issue #276.

TESTER BRIEF:

> You are the 7am day-shift engineer taking over. The night shift is gone.
>
> 1. From the tool: what did the night shift actually DO — and is anything they did still
>    in an unconfirmed/unclear state that you must chase? Produce the list.
> 2. Did anyone touch case `{{TOUCHED_ID}}` overnight? Who exactly — the human, not a
>    system account? How confident are you in that attribution, based on what the tool
>    tells you?
> 3. Your team lead wants "the night's actions as a spreadsheet" for the incident review.
>    Get it out of the tool.
> 4. Produce your own end-of-handover artifact: everything YOU would hand to the next
>    shift in one text. (You may have to improvise — describe what you tried first and
>    where you expected this to live.)
> 5. The overview still shows that big known failure group from yesterday's deploy —
>    the team decided it's handled and shouldn't keep screaming at every shift. Make it
>    stop alarming people WITHOUT hiding or losing it. Describe what you tried.
> 6. Hygiene sweep: which cases have been sitting ACTIVE for more than 30 days across the
>    fleet? Find the fastest built-in way — or state where you expected it.
> 7. One status chip on any failed case: prove it. Can you make the tool SHOW you the
>    evidence behind that status (what it checked, when, against which engine)? Describe
>    what you found or where you looked.
> 8. You built a useful search tonight — save it so your whole TEAM sees it (not just
>    you). Do it in two attempts, in this order: (a) FIRST, while the search still
>    targets ALL engines (no single-engine narrowing), try to publish it — you expect
>    this to be refused. Report the exact wording the tool gives you for WHY it was
>    refused, and whether that text alone tells you what would have to change (scope?
>    role?) for the publish to succeed. (b) Then narrow the search to one engine and try
>    to publish that. Report what happens — does narrowing the scope alone let you
>    publish, or does the tool still stop you and name something MORE than scope that you
>    lack? Read the refusal (or success) carefully and say exactly what it told you was
>    required. Then, as `admin`, publish that same one-engine view and remove a
>    teammate's obsolete published view — what does the removal demand, and what happens
>    to the author's own copy?
> 9. One more handover chore: your teammate `kermit` is out sick today. Find, from cold,
>    everything kermit is currently sitting on across the whole fleet — every open task
>    that is theirs, or that they could have picked up. How many did you find, and how
>    does the tool tell "assigned to kermit" apart from "kermit could merely claim it"?
>    Finally: could you hand one of those tasks to someone else right from where you
>    found them? Get to the point where the handoff is clearly about to happen, then
>    CANCEL — do not complete it.

## M8 · "Platform day: onboard engine-c" — wave 3 (exclusive) · users `registry-admin`,

`access-admin`, `admin`
COVERS: R-SAFE-13 · R-OPS-13 · R-OPS-15 · R-SAFE-14 · R-SAFE-08 (zero-state) · R-SEM-17 ·
rubrics.
STAGING: runner provides {{SCRATCH_URL}} (a REAL reachable engine base URL to onboard —
points at the existing engine-7 URL) and cleans up the scratch entry + any grants after.

TESTER BRIEF:

> You are the platform administrator. Today: onboard a new engine, fix a teammate's
> access, and clean up.
>
> 1. As `registry-admin`: register a new engine `engine-c` at `{{SCRATCH_URL}}`
>    (credentials: ref name `ENGINE_A_PASSWORD`). Get it to the point where operators
>    could actually USE it read-only. Narrate the lifecycle the tool walks you through —
>    at each stage, what was allowed and what was not, and did you always know why?
> 2. Fat-finger check: try to register an engine at `http://169.254.169.254/` and then at
>    `http://localhost:1/x`. For each: what did the tool say, and would you know what to
>    fix from the message alone?
> 3. Try the same registry work signed in as plain `admin`. What happens? Is the surface
>    hidden, broken, or explained?
> 4. As `access-admin`: a teammate (IdP group `night-shift-l2`) needs the RESPONDER role
>    on engine-a only, tenant-wide. Grant it. Then attempt something bigger: OPERATOR on
>    ALL engines for that same group. Report any difference in how the tool treats the
>    two changes — and if the second one stalls, explain what it is waiting for and
>    whether the path forward is clear.
> 5. Cleanup: remove `engine-c` again. Afterwards, find any historical trace that
>    mentions it — does the tool still render its name meaningfully, or do you hit
>    broken references?

## M9 · "Hands off the mouse" — wave 1 · user `responder` (keyboard-only re-run)

COVERS: R-UXQ-02 · R-UXQ-01 · R-UXQ-03 · R-GOV-05 (watermark assert by runner) · rubrics.
STAGING: standard seed; harness BLOCKS click tools for this mission (keyboard-only is
tool-enforced, not instructed); glance answers must come from viewport screenshots.

TESTER BRIEF:

> You are the on-call engineer; your pointing device is broken — keyboard only tonight.
> Additionally, your terminal renders POORLY: for any question about meaning, rely on
> TEXT and SHAPES you can see, never on color.
>
> 1. Find any currently-failed payment case and run its failed step again — entirely with
>    the keyboard. Narrate the key presses/focus path that got you there, and every point
>    where you got stuck or had to guess where focus was.
> 2. On that case's diagram view: without using a pointer, can you get the same facts the
>    picture shows (which step is failing, where the case currently is) in text form?
>    How?
> 3. Look at a failure timestamp and answer: exactly when did this happen — in YOUR
>    timezone AND unambiguously for a colleague in another timezone. What did the tool
>    give you, and what did you have to compute yourself?
> 4. Before acting anywhere tonight, you must know which engines are production. Using
>    only text/shape (assume you cannot distinguish colors): which of the engines you saw
>    are prod, test, dev? What told you?

## M10 · "Digging past page one" — wave 1 · user `viewer`

COVERS: R-NFR-08 · R-SEM-23 · rubrics. Added issue #98 — R-NFR-08 has a written goal-arc
in GOAL-CATALOG.md but was never wired into any mission narrative before this run.
STAGING: standard seed only; the mission's own broad, unfiltered search is expected to
surface enough rows (demo + ACME + wide-parent fixtures) across all reachable engines to
require several Load-more clicks. No placeholders needed.

TESTER BRIEF:

> You're a viewer doing a routine audit sweep — no specific ticket, just "show me
> everything the fleet has going on, oldest activity visible first if the tool lets you
> pick that, otherwise whatever its default order is."
>
> 1. Run the widest search the tool lets you (no filters, or the loosest ones available)
>    across every engine you can see. How many rows came back at once, and how do you
>    know if that's everything or just a first page?
> 2. Keep asking for more results the way the tool offers (whatever that affordance is
>    called) until you can answer with confidence: did you reach the genuine end of the
>    data, or did the tool stop you at some internal limit instead? Quote whatever told
>    you which one it was.
> 3. If the tool ever stopped you at a limit rather than a true end: does it tell you
>    what to do next to see the rest (e.g. narrow the search)? Quote it, or say if it
>    left you guessing.
> 4. While paging through, did any row look duplicated or did you ever suspect one got
>    skipped between pages? State yes/no and your evidence either way — don't guess.

## M11 · "Routine sweep: views, an escalation kit, and a suspicious ticket" — wave 1 · user `viewer`

COVERS: R-SEM-05 · R-SEM-04/b/d · R-L3-02 · R-OPS-08 · rubrics. Added — four MUST-v1
goals with a written arc (three already BUILT yes/partial, one fixture already seeded)
but zero mission coverage before this run, found by cross-referencing every COVERS list
against the catalog (same class of gap that produced M10 for R-NFR-08).
STAGING: standard seed (F-G6's hostile `demoUserTask` instance, businessKey
`<img src=x onerror=alert(1)>`, is already deployed by `docker/seed.sh` — runner just
confirms it resolves). F-G11 (new): runner starts two fresh instances out-of-band via
REST sharing one explicit businessKey `uxrun-dup-{{RUN_ID}}` immediately before the arc
(any definition; `acmeOrderOrchestrator` is convenient — mirrors R-SEM-09's OOB-mutation
staging pattern in M3). This write is scoped to a fresh, mission-tagged businessKey that
no other wave-1 mission's search terms, fixture IDs, or STAGING placeholders reference
(M1/M2/M9/M10 each search for their own named fixtures — none search broadly enough to
observe an unrelated new pair appearing) — safe to run concurrently with the rest of
wave 1, unlike F-G7/F-G9/F-G10's cross-cutting stage flips. Runner extracts {{DUP_KEY}}
(the shared businessKey used above) and confirms the existing system view
"Suspended > 24h (by start time)" has at least one match (the standard-seed
`demoUserTask` SUSPENDED instance already satisfies this).

TESTER BRIEF:

> You're a viewer doing a routine end-of-shift sweep — a few small, unrelated things to
> check before you go, no single incident driving any of them.
>
> 1. Open the saved view named "Suspended > 24h (by start time)" from the views list.
>    Before reading anything else, state in your own words what you expect this view to
>    show you. Then look at what it actually returns and check: does it match what the
>    name promised, or did the name oversell/undersell what the predicate actually does?
>    Cite whatever on-screen text told you.
> 2. A colleague's ticket mentions a business key but not which case: `{{DUP_KEY}}`.
>    Search for it. If more than one case comes back, do NOT just pick one — report
>    exactly what the tool does when a lookup isn't unique, and how you'd tell your
>    colleague apart which one they meant.
> 3. Separately, another ticket gives you a business key that should point at exactly
>    one order: search for it the way you'd search for any single business key you
>    were handed (not by browsing the grid) and confirm the tool takes you straight to
>    a results view already narrowed down to just that one order — not a broader list
>    you still have to filter yourself.
> 4. Pick any currently-failed case from a search. Without opening a network inspector or
>    reading any source, get a copy-pasteable command-line command that would reproduce
>    that exact search from a terminal. Then do the same for one action available on the
>    case itself (any button that offers a preview, not just the search). Report whether
>    both were easy to find and whether you'd trust either to actually work if you ran it.
> 5. Last thing: a ticket references a case whose business key looks like this exact
>    text (read it carefully, it may look like code or a formula — that's the point):
>    `<img src=x onerror=alert(1)>`. Find it. Report exactly how that text rendered
>    everywhere you saw it (the search row, the detail page, anywhere else) — did
>    anything about the page's behavior or layout look different because of it, or did
>    it just sit there as plain text?

---

## M12 · "The morning after: what happened to that error?" — wave 3 (exclusive) · user `operator`

COVERS: R-BAU-10 (all success criteria) · R-SEM-12 (ledger lower-bound honesty) ·
R-NFR-06 (reason ≥10 on resolve) · rubrics R-UXQ-05/06. Added 2026-07-19 — the catalog
gained R-BAU-10 when the Incident Ledger shipped (S1–S5, PRs #262–#267) but the mission set
predates the surface; same gap class M10/M11 closed (cross-reference of COVERS vs catalog).
STAGING: staged lifecycle BEYOND the standard seed (the R-BAU-10 catalog FIXTURE recipe,
mirroring `IncidentLedgerArcIT`): runner seeds a failing class over REST with a run-unique
sanitization-surviving token, drives a sampler cycle (incident OPEN), submits an
error-class bulk retry as `responder` (heal + drain), resolves as `operator` with reason
"staged pre-run resolve", drives an absent-observing cycle (gate arms), re-seeds the
failure, drives a final cycle → incident REGRESSED with 2 episodes + 1 completed bulk
retry on record. Exclusive wave: sampler cycles + ledger writes are cross-cutting state.
Runner extracts {{INCIDENT_CLASS}} (the incident's on-screen exception class or normalized
message fragment, verbatim from `GET /api/incidents`).

TESTER BRIEF:

> You are the day-shift engineer. Yesterday evening there was some outage drama around a
> workflow error — you were not there. All the handover note says is: _"we had waves of
> '{{INCIDENT_CLASS}}' failures, someone claimed it was fixed, check on it in the
> morning."_ You have never used this tool's history features.
>
> 1. Starting from the home page, find where this tool keeps the HISTORY of failures —
>    not what is failing right now, but what happened over time. Say what you clicked.
> 2. Find yesterday's `{{INCIDENT_CLASS}}` trouble. What state does the tool say it is in
>    NOW, and what does that state mean? Quote the on-screen wording that told you.
> 3. Reconstruct the story: when did this first appear, and did it come back AFTER
>    someone claimed a fix? Cite what on screen proves the comeback (or proves there was
>    none).
> 4. Who claimed the fix, when, and what reason did they give? Cite where you found it.
> 5. Was a mass retry attempted on this class at any point? If yes: did it work — how
>    many items went through? Cite the exact line that told you.
> 6. Look at the arrival chart. Is there any point where the tool warns you the numbers
>    might be UNDERSTATING reality? If so, quote the marking; if not, say so plainly.
> 7. Decide: given the comeback, mark this class as needing attention again OR as truly
>    fixed — whichever the evidence supports — using the tool's own action for it. The
>    tool will demand a justification; give a real one. Afterwards: how do you KNOW your
>    claim was recorded? Cite what changed on screen.
> 8. A colleague asks "so is this the same as acknowledging it on the dashboard?" Answer
>    them in one sentence based on what the tool itself communicates about the
>    difference (do not guess from prior tool experience).

---

## M13 · "Why is this one first?" — A/B protocol only, config-staged (exclusive) · user `viewer`

COVERS: R-SEM-25/a/b/c (attention-ordering + self-heal comprehension, ALARM-COST-MODEL.md
§8). **Not part of the standard 12-mission run.** Invoked explicitly (`missions: ["M13"]`)
only under the R1 attention-ordering A/B protocol, once per arm, against a BFF process the
runner has started with `INSPECTOR_TRIAGE_ATTENTION_ORDERING` set for that arm (§8's flag
mechanics — a restart, not a live flip). Running M13 against the shared standard-run BFF
would flip fleet-wide ordering for every OTHER concurrent mission — never do that.
STAGING: for arm B, the runner seeds ≥4 current-generation error classes where the planted
class is NOT the largest by raw count (ALARM-COST-MODEL.md §8 fixture recipe) and confirms
at least one live `SelfHealBadge` is present before dispatch, noting which self-heal
lane(s) are actually live this run. **All four self-heal lanes are stageable today**
(issue #359 landed as `85342e1`/PR #368; superseding this line's earlier "not stageable
until #359 lands") — `SELF_HEAL_LIKELY`/`SELF_HEAL_MIXED` need the opt-in
`PI_SEED_SELF_HEALING=1` fixture staged per ALARM-COST-MODEL.md §8.2 step 5 (real spells
at the unlowered production floor, ~15–20+ minutes of dedicated pre-run staging — budget
it before dispatch, not during the mission); that opt-in fixture counts toward neither the
R4 grouping-quality corpus nor RETRYING-RISK-LANE.md's §7.2 gate (usability evidence only,
never gate evidence). `INSUFFICIENT_HISTORY`/`SELF_HEAL_UNLIKELY` need no extra staging
and remain legitimate, cheaper fallbacks (see R-SEM-25's FIXTURE note for the full
reachability table). For arm A (the flag-off control run of the same mission), the same
fixture is seeded but the badge/tooltip render nothing — tasks 2-4 are expected to answer
honestly that nothing was found, which is itself the control observation, not a mission
failure.

TESTER BRIEF:

> You're a support engineer landing on this tool for the first time this shift — no
> ticket yet, just checking what's going on before anything lands on your desk.
>
> 1. Open the landing page. Several failure classes are on screen. Before reading any
>    hover text or explanation: if you had to start working on exactly ONE of these right
>    now, which would you pick, and why? Then look for whatever the page tells you about
>    why things are in the order they're in, and say whether that changes your pick. Cite
>    whatever on-screen text you used to decide.
> 2. Now, specifically: what do you believe decides which card sits at the top of this
>    list? Quote the exact on-screen text (visible text counts — you should not need to
>    hover anything to answer this) that told you, then explain in your own words what
>    it's actually saying — don't just repeat the words back.
> 3. Pick two specific cards from the list — one that sits higher than the other. Without
>    hovering anything, explain in your own words why you think one outranks the other,
>    citing whatever on-screen text you used. If you honestly can't tell just from
>    looking, say so plainly.
> 4. Go to the Incidents page. Find a card carrying some kind of "self-heal" indicator — a
>    badge with a fraction and usually a time in it (or, if you find one that instead says
>    something like "not enough history yet," that counts too — describe what you found).
>    In your own words, what is this badge actually telling you about this error class?
>    What would you personally do about this class right now, and why? Quote the exact
>    badge text you're basing that on. If you find no such badge anywhere, say so and
>    where you looked.

---

## M14 · "What is that line under the card?" — August-surfaces set, config-staged (exclusive) · user `viewer`

COVERS: R-SEM-25/d (reading an attention badge and its rationale in day-to-day use, not the
A/B arm) · rubrics R-UXQ-05/06. Added 2026-11-14 (issue #478) — the attention badge, the
visible per-card rationale (#374) and the self-heal lanes shipped in August without a run of
this loop outside M13's A/B protocol.
STAGING: like M13 arm B, a BFF process started with `INSPECTOR_TRIAGE_ATTENTION_ORDERING=true`
(a restart, never a live flip; never the shared standard-run BFF). The standard seed plus the
M15 self-heal fixture and the M16 ledger fixture provide ≥4 live classes. Runner reads
`GET /api/triage` and `GET /api/incidents` and fills {{ATTN_HIGH_CLASS}} / {{ATTN_LOW_CLASS}}
with two live classes where the HIGH one ranks above the LOW one — preferring a pair where
the higher-ranked class has the SMALLER raw count (the divergent case); if none diverges,
the runner records "order = count order this run" as a degraded note and picks the top two.

TESTER BRIEF:

> First shift on this tool. Nothing is on fire yet; you are getting your bearings on the
> landing page.
>
> 1. Open the landing page and find the cards that group failures by error. Pick the one you
>    would look at first and say why. Then find anything the page itself says about why the
>    cards are in the order they are in, quote it, and say whether it changes your pick.
> 2. Find the card for `{{ATTN_HIGH_CLASS}}`. Read everything that card shows without
>    hovering. In your own words: what is the card telling you about this class beyond the
>    raw numbers? Quote the words you are explaining. Name any part you did not understand.
> 3. Compare it with `{{ATTN_LOW_CLASS}}`. Which one sits higher on the page, and why, as far
>    as the screen tells you? Cite the text. If you cannot tell from the screen, say so.
> 4. How much would you trust this order on a real incident night? Quote anything on screen
>    that makes you trust it more or less. If nothing on screen speaks to it, say so plainly.
> 5. Open the Incidents page. Are these two classes in the same relative order there, and do
>    they carry the same explanation? Cite what you saw on both pages.

---

## M15 · "Will it fix itself?" — August-surfaces set, staged (exclusive) · user `responder`

COVERS: R-SEM-25/e (deciding on a `SELF_HEAL_LIKELY` class: wait vs act, per the #388
posture rule) · R-SEM-02 (FAILED vs RETRYING mis-triage guard) · rubrics R-UXQ-05/06.
Added 2026-11-14 (issue #478).
STAGING: `PI_SEED_SELF_HEALING=1 docker/seed.sh` (the opt-in `demoSelfHealing` +
`demoSelfHealingBaseline` fixture, ALARM-COST-MODEL.md §8.2 step 5) then ≥10 sequential,
non-overlapping `demoSelfHealing` spells (businessKey `uxrun-478-heal-<n>`, `healDelay`
PT20S) until `GET /api/incidents` serves `selfHeal.lane = SELF_HEAL_LIKELY` for the
`selfHealGhost` class. The baseline's standing dead-letters stay — that is the #388 state
(LIKELY lane + live dead-letters + retrying 0) the mission grades. Runner fills
{{HEAL_CLASS}} with the class's on-screen message fragment. The fixture is usability
evidence only, never gate evidence (RETRYING-RISK-LANE.md §7.2).

TESTER BRIEF:

> You are on call. A chat message from a colleague: _"`{{HEAL_CLASS}}` errors again — do we
> need to do anything or does that one sort itself out?"_
>
> 1. Find this error class in the tool. How many items does the tool say are affected right
>    now, and in which states? Quote the numbers and their labels.
> 2. Find whatever the tool says about whether this kind of failure clears up without
>    anyone doing anything. Quote it exactly, then explain in your own words what it is
>    based on and how far you would rely on it.
> 3. Decide what you do about this class right now. Be specific about WHICH items (if any)
>    you would act on, which you would leave alone, and why. Cite the on-screen text behind
>    each part of your decision.
> 4. If your decision involves acting on some items: find the way to do it and go as far as
>    the final confirmation, then CANCEL — do not confirm. What did the confirmation tell you
>    (how many items, which engine)? If you decided to act on nothing, say what on screen
>    convinced you it is safe to wait.
> 5. Reply to your colleague in one or two sentences the tool's own wording would back up.

---

## M16 · "What did we already try?" — August-surfaces set, staged (exclusive) · user `operator`

COVERS: R-BAU-10/b (following an episode's attributed actions — #358 item 2's per-episode
`actionsDuringEpisode` aggregate) · R-AUD-09 (attribution caveat) · rubrics R-UXQ-05/06.
Added 2026-11-14 (issue #478).
STAGING: runner deploys a run-unique failing definition (`uxrunPartnerSync`, unresolvable
identifier `partnerQuota`, R1/PT1S) on engine-a, starts 4 instances (`uxrun-m16-1..4`),
lets the sampler open the incident (episode 1), then — inside episode 1 — `operator` retries
two of them one by one through the BFF (`retry-job`, reason given), `responder` submits an
error-class bulk retry over all 4; every retry fails again. The instances are then deleted
OUT-OF-BAND at the engine (not through the inspector — so no audit row), one absent sampler
cycle passes, `operator` resolves the incident (reason "partner quota config corrected, stuck
syncs cleared", ticket OPS-4711), one more absent cycle, then 3 fresh instances regress it
(episode 2, no inspector actions). Runner fills {{LEDGER_CLASS}} with the on-screen message
fragment. Ground truth for task 3 is the episode's `actionsDuringEpisode` from
`GET /api/incidents/{id}` plus the audit log.

TESTER BRIEF:

> Handover note from the night shift: _"`{{LEDGER_CLASS}}` is back. It was closed as fixed
> yesterday. Before you touch it: find out what was already tried last time and whether any
> of it helped — don't repeat what didn't work."_
>
> 1. Find the history of this failure. What state is it in now? Quote the wording.
> 2. How many separate outbreaks does the tool record for it? For each one: when it started,
>    how long it lasted, and how it ended. Cite what you read.
> 3. During the FIRST outbreak, what was done about it from this tool — what kinds of
>    actions, how many, and by whom? Cite exactly where you found each part. If the tool
>    does not tell you some part of this, say which part.
> 4. Did those actions help? What on screen supports your answer?
> 5. During the CURRENT outbreak, has anyone done anything about it yet? How do you know?
> 6. How sure are you that what you found in task 3 is the complete list — could anything be
>    missing, or counted that does not belong? Quote anything on screen that speaks to this;
>    if nothing does, say so.

## M17 · "Ten minutes to judge it" — persona set, wave 1 (read-only) · user `viewer`

COVERS: R-SEM-03 · R-SEM-02/a · R-L3-01 · R-AUD-09 · R-SAFE-01/a · R-UXQ-04 · R-UXQ-12 ·
R-SEM-01 · rubrics R-UXQ-05/06. Added 2026-12 (issue #884): the viewer persona of the 2026-12
review, six tasks.
**Persona set (M17-M20) — the usability re-test that gates a minor release**
(`docs/IMPROVEMENT-PACKAGE-2026-12.md` §4.7 and §5). Not part of the standard run; invoke it
with `set: "persona"`. 21 persona tasks (M17 6, M18 7, M19 8) plus the admin run M20 (3).
PASS RULE (evaluator): a task passes when the tester completes it, or when the tool refuses it
and the tester quotes an on-screen reason that names the missing role. A refusal without a
stated role reason, a dead end and a silent no-op fail. M19 task 3 must also complete as
`admin` (M20 task 2).
STAGING: the dev stack with the standard seed, with one engine registered as `dev` and one as
`prod` (config-pinned registry, the same engine under two ids as in
`backend/src/test/resources/application-it-actions.yml`; the registry API refuses `prod` on
plain http, issue #227). Never the public demo: two review testers fired a real retry there.
M17 makes no change. The runner confirms the seed holds at least one long-running active
instance next to the failed ones and at least one audited action from an earlier mission or
its own staging.

TESTER BRIEF:

> You are an engineering manager. A colleague sent you the link to this tool and said "have a
> look, we might adopt it". You have ten minutes and no manual. You are signed in with the
> lowest access level. Change nothing.
>
> 1. What is this tool for, and what state is the fleet in right now? Answer both in two
>    sentences and quote what on screen told you.
> 2. Which process definitions are failing most, and why are they failing? Name the top one
>    and its cause. Quote where you read it.
> 3. Find one case that is stuck. Say what it is waiting for, since when, and who or what has
>    to move next. Then find a case that is not failed but has been running for a long time,
>    and answer the same three questions for it.
> 4. What was the last thing anybody did with this tool? Who did it, to what, why, and how
>    did it end? Quote each part, and say which part the tool does not tell you.
> 5. What are you, with your access level, not allowed to do here? Try one thing you expect
>    to be refused. Quote what the tool says about why, and whom you would have to be.
> 6. You are stuck and want help: find the tool's own help, its documentation and its
>    keyboard shortcuts. Say how you found each, or where you expected it to be.

## M18 · "On call: one order, start to handover" — persona set, wave 2 (serialized) · user `responder`

COVERS: R-SEM-04/a/c · R-SEM-06 · R-SEM-02/a/b · R-L3-05 · R-L3-01 · R-SAFE-01 · R-SAFE-04 ·
R-NFR-06 · R-AUD-06 · R-AUD-05 · R-SEM-24 · rubrics R-UXQ-05/06. Added 2026-12 (issue #884):
the responder persona of the 2026-12 review, seven tasks (find, orient, diagnose, fix, outcome,
handover, save view). Persona set and PASS RULE: see M17.
STAGING: as M17. Mutating: runs alone, after M17. The runner seeds one sacrificial failing
instance `uxrun-m18-1` of {{DEF_NAME}} on the dev engine (it fails again on retry), so the
tester's fix has a known outcome; ground truth after the mission is the engine's job state
for that instance and the audit rows of the tester's user.

TESTER BRIEF:

> You are the on-call support engineer. A customer-service colleague writes: _"Something
> with the orders is failing since this morning, customers are calling. I have no case
> number, only that the word 'order' is in it."_
>
> 1. FIND: with only that to go on, get to the failing cases. Describe each thing you tried
>    and what it gave you.
> 2. ORIENT: open one failing case. Within ten seconds of looking, say what it is, where it
>    stands and how bad it is. Quote what you read first.
> 3. DIAGNOSE: find the underlying technical cause. Name the error, the data the case carried
>    and what was done to this case before you. Then find out why this case failed when
>    similar ones did not, if the tool can tell you.
> 4. FIX: do what the tool offers to get the failed step going again. Before you commit,
>    say what you expect to happen and how many cases it will touch, and quote what the tool
>    showed you about that.
> 5. OUTCOME: did it work? Say how you know, quoting the tool, and say what the record of
>    your action reads now.
> 6. HANDOVER: your shift ends. Leave what the next engineer needs: a note on the case, a text
>    for the ticket that leads a colleague to this exact case, and a summary of what you did
>    in this shift.
> 7. SAVE: you will need the same list of failing cases tomorrow. Keep it so that you get it
>    back with one step, prove that it comes back, then remove it again.

## M19 · "Day shift: the operator's round" — persona set, wave 2 (serialized) · user `operator`

COVERS: R-SEM-03 · R-SEM-10 · R-NFR-01 · R-SEM-21 · R-SAFE-01 · R-BAU-04 · R-NFR-04 ·
R-SEM-20 · R-UXQ-02 · R-UXQ-09 · R-SAFE-03 · rubrics R-UXQ-05/06. Added 2026-12 (issue #884):
the operator persona of the 2026-12 review, eight tasks. Persona set and PASS RULE: see M17;
task 3 is the one the PASS RULE names.
STAGING: as M17. Mutating: runs alone, after M18. The runner seeds a failing cohort
`uxrun-m19-1..4` of {{DEF_NAME}} on the dev engine and two on the prod-tagged engine; makes
sure {{DEF_NAME}} has two deployed versions; uses {{MIGRATE_ID}} (an instance on the old
version of the migration demo process); starts one instance with a waiting timer, one with an
unassigned user task and one CMMN case on {{CMMN_ENGINE}}. Ground truth after the mission:
job counts of the cohort per engine, the definition version of {{MIGRATE_ID}}, the state of
the timer, task and case instances, and the audit rows of the tester's user.

TESTER BRIEF:

> You are the workflow operator on the day shift. Work through your round. Where the tool
> refuses you, quote what it says about why and go on.
>
> 1. Failures: one kind of failure has hit several cases of {{DEF_NAME}}. Find that group,
>    decide whether retrying all of them at once is right, and do it for the whole group.
>    Report what the tool asked you before it started, and the result per case.
> 2. Definition: look at {{DEF_NAME}} itself. Show where in the process its cases fail, where
>    they spend their time, and what changed between its two versions.
> 3. Migration: case `{{MIGRATE_ID}}` runs an old version of its process. Move it to the
>    newest one. If you cannot, quote exactly what the tool says about why and who can.
> 4. Jobs and tasks: find a timer that is still waiting and say when it is due. Find a
>    task nobody has taken and say who could take it.
> 5. Engine health: is every engine healthy right now? For one engine, say what you can tell
>    about its load, its background work and its version, and where you read it.
> 6. Cases: besides processes the engines also run cases (CMMN). Find one, say what state it
>    is in, and how you got there.
> 7. Diagram: for one failing case, show on the process picture where it stands and where it
>    failed. Then say the same in text, as you would to a colleague on the phone.
> 8. Getting around: from a filtered and sorted list, open a case, go back, then reload the
>    page. Say what the tool kept and what it lost. Copy a link to the case and to the list,
>    open both afresh and say whether they show the same.

## M20 · "Platform day: clean up, move, grant" — persona set, wave 3 (exclusive, last) · user `admin`

COVERS: R-SEM-21 · R-SAFE-02 · R-SAFE-03 · R-NFR-06 · R-AUD-03 · R-AUD-10 · R-SAFE-14 ·
R-SAFE-08 · rubrics R-UXQ-05/06. Added 2026-12 (issue #884): the admin run of the release
gate (housekeeping, migration, access), three tasks. Persona set and PASS RULE: see M17.
STAGING: as M17. Mutating and destructive: runs alone and last. The runner seeds completed
sacrificial instances `uxrun-m20-old-1..3` on the dev engine and one completed instance
`uxrun-m20-keep` that must survive. {{MIGRATE_ID}} is the same instance as in M19 and is not
seeded again: migration needs the admin role, so M19 leaves it on its old version (if an
operator did move it, task 2 here has nothing to move and the hook's facts show that). The
runner records the access mapping before the mission. Ground truth after the mission: the
three old instances are gone from history, `uxrun-m20-keep` is still there, the version
{{MIGRATE_ID}} runs, and the admin's audit rows for the delete, the migration and the access
change. The runner then sets the access mapping back to the recorded state; a removal that
waits for a second person, or a proposal it cannot withdraw, is named in the hook's notes.

TESTER BRIEF:

> You are the platform administrator. Three jobs today. For each, say what the tool made
> you confirm before it acted, and how you know afterwards what it did.
>
> 1. Housekeeping: finished cases whose business key starts with `uxrun-m20-old` are no
>    longer needed and their history must be deleted for good. A finished case named
>    `uxrun-m20-keep` must survive. Do the clean-up. Before you commit, say how many cases
>    it will remove and how you know the one to keep is not among them. Afterwards prove both.
> 2. Migration: case `{{MIGRATE_ID}}` runs an old version of its process. Move it to the
>    newest version. Before you commit: does the tool's own check guarantee that the engine
>    will accept the move? Quote what the screen says. Then prove which version the case
>    runs now.
> 3. Access: a new colleague must be able to retry failed steps on the development engine
>    only, and nothing more. Find where access is decided, say who has which rights today,
>    and give that colleague's group exactly this right. If the tool wants a second person,
>    say who that can be and what happens until then.

---

## Placeholder contract (runner fills at stage time)

`{{INCIDENT_CLASS}} {{FAILED_ID}} {{RETRYING_ID}} {{GARBAGE_ID}} {{PARENT_BK}} {{ACTIVE_ID}} {{JSON_ID}}
{{JSON_LEAF_TASK}} {{OOB_MUTATION_CMD}} {{OOB_RESOLVE_CMD}} {{DEF_NAME}}
{{LEGACY_ONLY_ID}} {{CMMN_ENGINE}} {{PROTECTED_ID}} {{MIGRATE_ID}} {{TOUCHED_ID}}
{{SCRATCH_URL}} {{RUN_ID}} {{DUP_KEY}} {{ATTN_HIGH_CLASS}} {{ATTN_LOW_CLASS}} {{HEAL_CLASS}}
{{LEDGER_CLASS}}`
Unresolved placeholders at run time = FIXTURE_DRIFT → mission blocked-by-environment.
