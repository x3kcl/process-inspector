# Contributing

One maintainer. Changes land as pull requests. `main` is protected: the `ci.yml` checks are required, force-push and deletion are blocked, history stays linear. The repository admin can bypass that ruleset in an emergency. The path is in [docs/RUNBOOK.md](docs/RUNBOOK.md) §0. Do not use it for a normal change.

## Dev loop

Read [docs/START-HERE.md](docs/START-HERE.md) once. Then:

1. `scripts/ci-runner.sh ensure` so a runner slot is online.
2. Backend unit tests: `cd backend && mvn -B test`.
3. Frontend: `cd frontend && npm ci && npm test && npm run lint`.
4. The cheap mirror of CI: `bash ci/contract.sh ci-light` (`scripts/ci-local.sh` wraps it; `--fix` applies Spotless and Prettier). Land with `scripts/pr-queue.sh <PR>`.
5. Open a pull request. Watch it with `scripts/ci-watch.sh <pr-head-sha>`. Queue it only when that SHA is green; never press Merge.

Engine integration tests need the compose harness. Read `.claude/skills/engine-harness` before adding one. Seed over REST.

A behavior change updates the matching section of `docs/SPECIFICATION.md`, `docs/ARCHITECTURE.md`, or `docs/OPERATIONS.md` in the same pull request.

## Pull requests from a fork

A pull request from a fork gets **no checks**. Every `ci.yml` job runs on the project's self-hosted runner slots and needs a repository secret, and the runners mount the host's Docker socket, so they never run code from a fork ([docs/OPERATIONS.md](docs/OPERATIONS.md) §8: "trusted-operator model — no fork PRs"). The checks will stay pending; that is expected.

What happens instead: the maintainer reads the diff, pushes your commits (authorship kept) to a branch inside this repository, and opens a pull request from that branch that links yours. CI runs there, the merge queue lands it, and your pull request is closed with a pointer to the landed one. To make that quick: keep the change small, put the failing test in its own first commit ([docs/landing-rules.md](docs/landing-rules.md)), and run `cd backend && mvn -B test` and `cd frontend && npm ci && npm test && npm run lint` yourself; neither needs a runner. Step 1 and steps 4 to 5 of the dev loop above are for people with push access.

## Secrets

Env refs only (`password-ref`). Never a secret in a config value, a log line, or an API response.

## License

Apache-2.0. See [LICENSE](LICENSE). The bpmn.io watermark stays. The build fails if a frontend source removes it.
