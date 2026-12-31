# Flowable Multi-Instance Process Inspector

[![CI](https://github.com/x3kcl/process-inspector/actions/workflows/ci.yml/badge.svg)](https://github.com/x3kcl/process-inspector/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/x3kcl/process-inspector)](https://github.com/x3kcl/process-inspector/releases/latest)
[![tested against Flowable 6.3 | 6.8 | 7.1 | 7.2 | 8.0](https://img.shields.io/badge/tested%20against-Flowable%206.3%20%7C%206.8%20%7C%207.1%20%7C%207.2%20%7C%208.0-blue)](https://github.com/x3kcl/process-inspector/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/x3kcl/process-inspector)](LICENSE)

An operations console for fleets of Flowable engines. One screen shows what is failing across
**several independent engines**, grouped by error class; from there you open an instance, see
why it failed, and **fix** it (retry, edit a variable, move the token, migrate), with roles, a
guard before every risky action, and an audit trail. It talks to the engines strictly over the
Flowable REST API (6.3 to 8.0): nothing is installed in an engine, and no engine database is
touched.

| Triage: failures across the fleet by error class | Instance detail: where and why it failed | Guard: verify a change before it is sent |
|---|---|---|
| [![Triage landing](docs/img/triage.png)](docs/img/triage.png) | [![Instance detail](docs/img/instance-detail.png)](docs/img/instance-detail.png) | [![Guard modal](docs/img/guard-modal.png)](docs/img/guard-modal.png) |

Screenshots are frames of the feature videos in `presentation/videos/` (recorded 2026-09, v0.11.1).

## Try it

**Public demo:** <https://pi.naumann.cloud>. Sign in as `viewer`, `responder` or `operator`,
password `demo`. The [tutorials](docs/tutorials/) walk through it step by step.

**On your machine, from the released images** (Docker Hub and ghcr.io):

```bash
curl -LO https://github.com/x3kcl/process-inspector/releases/latest/download/docker-compose.release.yml
# With two seeded demo engines, so the triage page has something to show:
INSPECTOR_DEV_PASSWORD=pick-one docker compose -f docker-compose.release.yml --profile demo up -d
# UI on http://localhost:8080 (loopback only; PI_BIND_ADDRESS=0.0.0.0 to serve the LAN, behind TLS).
# Sign in as viewer / responder / operator / admin with the password you picked.
# The engines need a minute or two to start; the seed runs after that.

# Against your own engines: leave the profile out and point the inspector at them.
INSPECTOR_DEV_PASSWORD=pick-one \
  INSPECTOR_ENGINE_A_BASE_URL=http://engine.example:8080/flowable-rest/service ENGINE_A_PASSWORD=... \
  docker compose -f docker-compose.release.yml up -d
# Engine B: INSPECTOR_ENGINE_B_BASE_URL + ENGINE_B_PASSWORD. An engine that is not set shows as unreachable.
# Engine B is tagged as production; set INSPECTOR_ENGINE_B_ENVIRONMENT=dev (or test) before the first start to change it.
# Pulls from Docker Hub by default, PI_REGISTRY=ghcr.io/x3kcl to use GHCR.
```

For a production install (TLS, sign-in through your OIDC identity provider, role-split Postgres) follow [docs/INSTALL.md](docs/INSTALL.md).

## How it compares

Facts only; check each project's own pages for its current state.

- **Flowable 6.x Admin app** (part of the open-source 6.x UI apps): talks to one configured
  engine endpoint at a time, and Flowable 7 and later no longer ship it. The Inspector reads
  6.3 to 8.0 engines side by side in one view.
- **Flowatch** describes itself as "the browser GUI for Flowable 7+ OSS": one engine, and the
  browser holds the engine credentials. In the Inspector the server (BFF) holds them; the
  browser never sees an engine credential, and every operator action passes a role check, a
  guard and the audit trail.
- **Flowable Hub** is the operations product of Flowable's commercial offering. The
  Inspector is Apache-2.0 and works against the open-source engines over their REST API.

## Versions and upgrades

- **Flowable engines:** every change is tested against real 6.3, 6.8, 7.1, 7.2 and 8.0 engines
  before it lands on `main` (the badge above; `scripts/readme-tested-against-selftest.sh` keeps it equal to
  the harness in `docker/docker-compose.dev.yml`).
- **Supported releases:** security fixes go to the latest minor line only
  ([SECURITY.md](SECURITY.md)).
- **Upgrading:** read the release's upgrade notes in [CHANGELOG.md](CHANGELOG.md), back up
  the `inspector` database, then swap the image tag. Schema changes are applied at start.

## Status

Latest release: [v0.14.0](https://github.com/x3kcl/process-inspector/releases/tag/v0.14.0)
(2026-12-31): drill-down into sub-processes and called instances in the diagram, on top of the
production install, Jobs and Cases pages, signed incident webhook, log and trace
links, and engine-side migration validation on Flowable 8.0. What changed per release:
[CHANGELOG.md](CHANGELOG.md). Attention ordering is shipped and **flag-off**
(`inspector.triage.attention-ordering`).

The product shape is the v2 train in [docs/SPECIFICATION.md](docs/SPECIFICATION.md) §12:
the three-stage UI (`/` triage · `/search` · `/inspect/{engineId}/{id}`), the verb catalog
behind the guard ladder and the fail-closed audit, tracked bulk operations, saved/shared
views, person task search (`/tasks`), CMMN case detail, migration, registry and access
administration, and break-glass. Per-slice provenance:
[docs/IMPLEMENTATION-PLAN.md](docs/IMPLEMENTATION-PLAN.md).

Open work: the 2026-12 improvement package
([docs/IMPROVEMENT-PACKAGE-2026-12.md](docs/IMPROVEMENT-PACKAGE-2026-12.md)).

## Documents

**Using the Inspector** (operator-facing):

| File | Content |
|---|---|
| [docs/PRODUCT-GUIDE.md](docs/PRODUCT-GUIDE.md) | **The user-facing manual**: roles, every surface (triage landing, incidents, search, instance/case detail, bulk, admin), how to read the honesty markers, and which actions exist at which role floor |
| [docs/tutorials/](docs/tutorials/) | Eight task-based walkthroughs — sign in to the demo (https://pi.naumann.cloud, users `viewer`/`responder`/`operator`, public password `demo`) or the local dev compose (all ladder users, password `dev`) and follow the numbered steps |
| [docs/OPERATOR-QUICK-START.md](docs/OPERATOR-QUICK-START.md) | Ten minutes of onboarding before your first shift; pair with [docs/AUDIT-ATTRIBUTION.md](docs/AUDIT-ATTRIBUTION.md) before your first mutation |
| [docs/INSTALL.md](docs/INSTALL.md) | Production install: `docker-compose.prod.yml`, TLS proxy, OIDC sign-in, Keycloak example, upgrade and backup |
| [docs/START-HERE.md](docs/START-HERE.md) | Two pages: what it is, the three stages, where each doc's truth lives, how to run and change it |
| [docs/RUNBOOK.md](docs/RUNBOOK.md) · [docs/OPERATIONS.md](docs/OPERATIONS.md) | Operating the Inspector itself: health, recovery, break-glass, threat model, CI gates |
| [SECURITY.md](SECURITY.md) · [CONTRIBUTING.md](CONTRIBUTING.md) | How to report a vulnerability, and how a change lands |

**Design & engineering** (the docs are the spec):

| File | Content |
|---|---|
| [docs/SPECIFICATION.md](docs/SPECIFICATION.md) | The product spec (design principles, status model, three-stage UI, verb catalog, guard ladder, release train) |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Multi-instance design: BFF topology, composite IDs, fan-out with partial results, the corrected FAILED/dead-letter status join, **Engine Registry data model** |
| [docs/IMPLEMENTATION-PLAN.md](docs/IMPLEMENTATION-PLAN.md) | Milestones M0–M6 + v1.x/v2 release train, module by module |
| [docs/DESIGN-REVIEW.md](docs/DESIGN-REVIEW.md) | Provenance: research, the four-seat panel (v2.0), tech-stack ADRs (v2.2), the 14-seat board (v3.0) |
| [docs/REQUIREMENTS-REGISTER.md](docs/REQUIREMENTS-REGISTER.md) | All board-accepted requirements, ID'd and prioritized (MUST-v1 / SHOULD-v1.x / COULD-v2) |
| [docs/TEST-STRATEGY.md](docs/TEST-STRATEGY.md) | Risk-ranked coverage floors, milestone gates, defect taxonomy, perf/security plans, testability hooks |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | Running the Inspector itself: health, telemetry, recovery, threat model, CI gates, runbook index |

## Repo layout

```
backend/    Spring Boot 4.2 BFF (Java 25): engine registry, fan-out reads, corrective actions, audit
frontend/   Vite + React + TypeScript SPA: triage, search, instance and case detail, admin
docker/     Dev harness (compose profiles per Flowable version, seed.sh), release and demo compose files
```

## Development quick start

```bash
# 1. Two demo Flowable 6.8 engines on :8081/:8082 (the default profile, flowable-6 —
#    selected by docker/.env COMPOSE_PROFILES; the CLI --profile flag overrides it)
docker compose -f docker/docker-compose.dev.yml up -d

# Optional extras:
docker compose -f docker/docker-compose.dev.yml --profile flowable-7 up -d   # Flowable 7.1 on :8083
docker compose -f docker/docker-compose.dev.yml --profile legacy up -d       # Flowable 6.3.1 on :8084 (pre-cliff)
docker compose -f docker/docker-compose.dev.yml --profile flap up -d         # flap on :8086 — an APPLICATION embedding
                                                                            # Flowable 7 (Boot layout: /process-api +
                                                                            # root-level /cmmn-api, /external-job-api)
docker compose -f docker/docker-compose.dev.yml --profile postgres up -d     # BFF DB (M4) on :5433

# 2. Seed the demo catalog (idempotent deploys, REST-only). No-arg mode auto-discovers
#    and seeds EVERY reachable engine (:8081-:8084): completed, organically dead-lettered,
#    pinned-RETRYING, active-on-user-task, suspended, timer-stuck and failing-child
#    (failedInSubprocess) instances.
bash docker/seed.sh                                               # all reachable engines
bash docker/seed.sh http://localhost:8082/flowable-rest/service   # or exactly one

# 3. BFF on :8085 (engine credentials come from the environment, never from config)
export ENGINE_A_PASSWORD=test ENGINE_B_PASSWORD=test
cd backend && mvn spring-boot:run

# 4. UI on :5173 (proxies /api to the BFF)
cd frontend && npm install && npm run dev
```

Registered engines live in `backend/src/main/resources/application.yml` under `inspector.engines`
(see ARCHITECTURE.md §3 for the full field reference). `GET :8085/api/engines` is the Stage 0
health strip: reachability, version, capability flags, the four job-lane counts and the
executor-starvation alarms per engine.

### Docker image

```bash
# Multi-stage build (maven builder → JRE 25 alpine, runs as non-root, port 8080):
docker build -t process-inspector .
docker run -p 8080:8080 -e ENGINE_A_PASSWORD=test -e ENGINE_B_PASSWORD=test process-inspector
```

### Released images (Docker Hub + ghcr.io)

Every `v*` tag publishes versioned images to **both** registries — the BFF (Spring Boot)
and the web tier (nginx: SPA + `/api` proxy) — plus a GitHub Release with a quick-start
compose attached (`.github/workflows/release.yml`, OPERATIONS §5):

| Image | Docker Hub | GHCR |
|-------|------------|------|
| BFF   | `docker.io/x3kcl/process-inspector-bff` | `ghcr.io/x3kcl/process-inspector-bff` |
| Web   | `docker.io/x3kcl/process-inspector-web` | `ghcr.io/x3kcl/process-inspector-web` |
| Demo seed | `docker.io/x3kcl/process-inspector-seed` | `ghcr.io/x3kcl/process-inspector-seed` |

The command is under [Try it](#try-it).

Every published image carries a signed build-provenance and SBOM attestation. To check that an
image was built by this repository's workflows (needs the GitHub CLI):

```bash
gh attestation verify oci://docker.io/x3kcl/process-inspector-bff:1.2.3 --repo x3kcl/process-inspector
```

New versions are cut from the Actions tab (`cut-release` → patch/minor/major — green-CI
gated, auto-computes the next semver, tags, publishes the images and the Release), and every green
merge-queue batch that lands on `main` additionally publishes moving `:edge` + `:sha-<short>`
images (`publish-edge.yml`) for tracking the latest verified build.

### Backend tests

```bash
cd backend
mvn test      # unit ladder (rungs 1–3 + ArchUnit no-sleep rule) — no docker needed
mvn spotless:apply   # format (palantir style) — spotless:check is a CI hard failure
mvn verify    # + dockerized integration tests (*IT) — requires the FULL engine matrix:
#   docker compose -f docker/docker-compose.dev.yml --profile flowable-6 \
#     --profile flowable-7 --profile legacy up -d
# (EngineHealthIT → 6.8 :8081, EngineHealth7IT → 7.1 :8083, EngineHealthLegacyIT → 6.3.1 :8084;
#  a down engine fails loudly with the compose command — never a silent skip)
```

### Frontend tests & codegen

```bash
cd frontend
npm test             # vitest (URL-state codec, partial-results/zero-state derivations)
npm run lint         # ESLint strict-type-checked — CI hard failure
npm run format:check # Prettier — CI hard failure
npm run build        # watermark + no-enterprise guards, tsc, vite build
npm run gen:api      # regenerate src/api/schema.d.ts from the RUNNING BFF's /v3/api-docs
                     # (commit the result after any backend DTO change)
```

Sign-in in dev uses the BFF's built-in ladder users (`viewer`/`responder`/`operator`/`admin`,
password `dev` unless `INSPECTOR_DEV_PASSWORD` is set). The dev compose stack, `mvn spring-boot:run`
and the Vite dev server listen on loopback only; set `PI_BIND_ADDRESS=0.0.0.0` to opt in to LAN
access (never with the default credentials on a shared network).

On the public demo only `viewer`, `responder` and `operator` are public, with the password
`demo`. The administrative personas (`admin`, `registry-admin`, `registry-admin-2`,
`access-admin`, `metrics`) are not public there; use the local stack for the flows that need
them. A deployment can split its logins the same way: `inspector.security.public-users` sign
in with `inspector.security.public-password` only, every other user with
`inspector.security.dev-password` only (OPERATIONS §5).

## License

Licensed under the **Apache License, Version 2.0** — see [LICENSE](LICENSE) and
[NOTICE](NOTICE). Apache-2.0 was chosen to match the project's dependency ecosystem
(Spring, Flowable) and for its explicit patent grant.

This codebase was developed with substantial AI assistance (Anthropic's Claude) under
human direction and review. Anthropic's terms assign output rights to the customer;
under Swiss copyright law purely machine-generated fragments may not attract copyright,
so the license applies to all protectable subject matter without warranting copyright
subsistence in any individual fragment (details in NOTICE).

Third-party note: bpmn-js, when bundled, is used under the
[bpmn.io license](https://bpmn.io/license/) — the "Powered by bpmn.io" watermark must
remain visible and unmodified. This is build-enforced: `npm run build` fails if any
frontend source references the watermark element (`frontend/scripts/check-bpmn-watermark.mjs`).
