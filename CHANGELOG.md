# Changelog

What changed per release, newest first, written by hand for someone who runs the console.
The full pull-request list of a release is on its
[GitHub Release](https://github.com/x3kcl/process-inspector/releases) page. **Upgrade notes** name
what an operator has to do or will see change; "none" means a plain image swap.

Database schema changes are applied by the BFF at start (Flyway); take a backup of the
`inspector` database before any upgrade (docs/RUNBOOK.md).

## Unreleased / v0.12.1

Patch release: dependency fixes, release tooling and docs; no feature change.

### Highlights

- **Security fixes in the images.** Spring Boot 4.1.4 (Tomcat 11.0.30: CVE-2026-118028;
  spring-boot-security: CVE-2026-59414) and parse5 8.1.1 (GHSA-wp8c-jm64-5g84) (#827). The
  published v0.12.0 images still carry these.
- **The release quick-start command works as published.** It now sets
  `INSPECTOR_DEV_PASSWORD`; the release workflow runs every `docker compose` command of the
  release text through `docker compose config` before publishing (#843).
- **Release notes are grouped** (Security, Fixes, Features, Operations, Dependencies, Docs,
  Internal) and each release links its upgrade notes in this file (#844).
- **README for evaluators**: demo link, released-image quick start and the tested Flowable
  versions first; fork pull requests are described in CONTRIBUTING (#845).
- **Vulnerability reports** go through GitHub's private "Report a vulnerability" form (#846).
- Build and CI: Keycloak integration-test start timeout (#840), Dependabot coverage (#841),
  the supply-chain scan runs as its own scheduled workflow (#847).

### Upgrade notes

- None for a running deployment.

## v0.12.0 — 2026-12-17

### Highlights

- **Secret-named variables are masked** on every read surface, in search and in the cURL
  echo (#742); an OPERATOR or higher can reveal one value, and the reveal is audited (#743).
  The name matcher is configurable (#741).
- **Per-engine read scope is enforced everywhere**: engine list, system page, jobs explorer,
  task browser and task identity links show only engines the user has a role on (#740, #747,
  #752); fleet-wide reads need a role on at least one engine (#758).
- **Definition heat**: a Heat tab on the definition page shows where instances of a
  definition wait and fail (#783, #784, #785).
- **`METRICS` fleet grant** for `/actuator/prometheus` and `/actuator/info` (#772).
- **Quick-start and dev stacks publish ports on loopback only** by default (#800).
- Fixes: editing a null-valued case variable and restart-as-new on Flowable 6.3 (#718),
  diagrams of 6.3 instances without sequence-flow history (#729), reschedule names the
  replacement timer job (#744), the registry drift warning names the differing fields (#629).
- Internal: engine reads and request bodies are typed records end to end (#474, #720).

### Upgrade notes

- **Metrics scrape (#772).** An account without the `METRICS` grant gets `403` on
  `/actuator/prometheus`, including a ladder VIEWER/OPERATOR and an engine-scoped ADMIN.
  Grant `METRICS` to the scrape account before upgrading, or alerts go silent behind a
  failing scrape. Details: docs/OPERATIONS.md, "Upgrade note (#772)".
- **Quick-start compose binds 127.0.0.1.** `docker-compose.release.yml` no longer serves
  the UI on all interfaces. Set `PI_BIND_ADDRESS=0.0.0.0` to keep LAN access (put TLS in
  front first).
- **Quick-start sign-in password.** `INSPECTOR_DEV_PASSWORD` now reaches the BFF (it is
  passed as `INSPECTOR_SECURITY_DEVPASSWORD`; the name used before did not). After the
  upgrade the ladder users sign in with the password you set.
- **Users without any role** now see a no-access page instead of empty fleet views.
- Schema: V29 (metrics grant), applied at start.

## v0.11.2 — 2026-11-16

### Highlights

- **Day-2 operations surfaces**: jobs explorer with timer reschedule and history-job moves
  (#573), task administration and bulk reassign (#574), participants, executions and
  decisions on the instance (#575), definition and deployment catalog (#577), tracked bulk
  delete of completed history (#576), system info and throughput windows (#572), history-job
  lane and health advisor (#571).
- **Migration**: cohort analysis and mapping editor (#482, #498), cohort execution through
  the bulk machinery (#496), hierarchy-aware migration, children before parent (#497), case
  cohort migration (#500).
- **CMMN** plan-item and case verbs (#579).
- **Engines with OAuth2 or a custom header** can be registered (#581).
- **Instance diagram**: execution overlay with route taken, completed and armed nodes and
  duration badges (#677); toolbar, legend, centred fit (#673); readable in dark theme (#674);
  timeline with millisecond durations (#675).
- **Observability**: dashboards, alert rules and off-by-default tracing (#562, #569, #570).
- Shell: omnibox shortcut, cheat sheet, breadcrumbs on the detail page (#541).
- Platform: Spring Boot 4.1 (#440) and Java 25 (#441); several dependency advisories fixed,
  and the web image is now scanned like the BFF image (#410).

### Upgrade notes

- **Java 25.** The published images bring their own runtime: nothing to do. A build from
  source needs JDK 25.
- Schema: V23 to V28, applied at start.
- Tracing is off unless you turn it on (docs/OPERATIONS.md).

## v0.11.1 — 2026-08-08

### Highlights

- **Attention ordering says why**: the rationale of a triage row is visible text, not a
  hover (#374); self-heal wording is the same on every surface and names dead-letters as
  needing action (#387, #388).
- **Incident ledger**: each occurrence records which engines were observed, which closes
  false `SELF_HEALED` and false `REGRESSED` results when part of the fleet was not read
  (#372, #380); corrective actions are attributed to the episode (#358).
- Deploy script refuses to run when the running stack does not match the compose file
  (#370).

### Upgrade notes

- Schema: V22, applied at start. Otherwise none.

## v0.11.0 — 2026-08-04

### Highlights

- Research and measurement behind the attention ordering: burst-aware frequency and the
  recorded A/B verdict (#365, #366, #367, #373); retry-effectiveness measurement (#358).
- Test and CI hardening: migration findings run against both engine majors (#362).
- No user-visible feature change against v0.10.0.

### Upgrade notes

- None.
