---
name: pr-queue
description: Landing a pull request through the ci-lib merge queue with scripts/pr-queue.sh. Read when the pull-request head is green and the work is done, or when a queue step was refused or is waiting.
---
# Queue and land a pull request

`main` takes changes only through the queue (`merge-queue@process-inspector` on hp02, one-minute timer).
Never press Merge, never push `main`. Heavy checks (`docker`, `integration`) report on the `mq/**` batch,
not on the pull request, so the batch is the real gate.

1. `scripts/ci-watch.sh <head-sha>` is green (PR lane: lint, unit, frontend, e2e).
2. `scripts/pr-queue.sh <PR>` adds the `queue` label. Exit 1 = a `pull_request` run on the head (`ci`, `supply-chain-pr`, ... every one, newest per workflow) is red or still running: fix it, do not force it.
3. `scripts/pr-queue.sh --watch <PR>`: exit 0 merged; exit 1 the queue removed the label (its comment is printed:
   a red batch or a rebase conflict; read the failing job log before assuming it is yours) or refused the head (label kept; code, what and remedy printed; push a new head). A refusal for an older head is ignored; exit 3 timeout.
4. `scripts/pr-queue.sh --status <PR>` prints label, head run, merged flag, and `refused: <code or marker>` when the queue refused the current head.

Where the verdict comes from (#792): the pinned ci-lib's `.ci-lib/mq/pr_status.py` (cloned into `.ci-lib` only by the
CI action `.github/actions/ci-lib`; a local checkout has none, so the comment scan runs there unless `PQ_PR_STATUS`
points at a copy of ci-lib at the pinned tag, e.g. a checkout of tag `CI_LIB_TAG`; empty turns it off). It reads the newest `mq-verdict`
record for the current head. Refused codes: `lane-red`, `red-first`, `red-frozen`, `conflict`, `culprit`, `no-lane-run`
(a lane skipped; rebase), `withdrawn`, `policy`, `same-tree-red`. Waiting codes (the watch goes on): `infra`, `timeout`,
`not-eligible`, `policy-unanswered`. Without that file the script scans the comments itself: an `mq-verdict` with
`state:refused`, or the markers `mq-red:`, `mq-red-first:`, `mq-red-frozen:`, `mq-skip:`.

`CI_MQ_ON_REFUSE` (a queue hook that runs a command per refusal) is not used here: `--watch` already reports a
refusal to whoever queued the pull request, and a second channel would repeat it.

Offline proof of the script: `scripts/pr-queue-selftest.sh` (the comment scan) and
`scripts/pr-queue-libverdict-selftest.sh` (the `pr_status.py` path); both use a stubbed `curl` and are part of `lint`.
Standing approval to queue is the operator's call: queue only when the task or the operator says so.
Prod/demo deploy is separate. The admin bypass (RUNBOOK §0) is the emergency path only.
