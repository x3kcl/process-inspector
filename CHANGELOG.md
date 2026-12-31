# Changelog

What changed per release, newest first, written by hand for someone who runs the console.
The full pull-request list of a release is on its
[GitHub Release](https://github.com/x3kcl/process-inspector/releases) page. **Upgrade notes** name
what an operator has to do or will see change; "none" means a plain image swap.

Database schema changes are applied by the BFF at start (Flyway); take a backup of the
`inspector` database before any upgrade (docs/RUNBOOK.md).

## Unreleased

## v0.14.0 — 2026-12-31

### Highlights

- **Diagram drill-down**: a collapsed sub-process shows when a step inside it failed, one click
  from the failure banner or the "Waiting on" line opens the step where it is drawn, and a call
  activity links to its child instance.
- **Security**: `js-yaml` and `minimatch` updated for GHSA-2xrw-5p2q-h55j, GHSA-p9q2-3w37-w9wr,
  GHSA-69rp-mmxg-f33g and GHSA-x3pc-7mcg-p4r2. Both are used when the frontend is built, not in
  the browser or the BFF.

### Upgrade notes

None. No schema change.

## v0.13.0 — 2026-12-26

v0.12.1 was not released; its fixes are part of this version.

### Highlights

- **Production install**: `process-inspector-prod.tar.gz` holds a compose file with a TLS proxy,
  OIDC sign-in, an optional Keycloak example and separate database roles; steps in
  docs/INSTALL.md (#888, #889, #890, #919). The quick-start compose has a `demo` profile with two
  seeded engines (#885). Images carry build provenance and an SBOM attestation (#887).
- **Jobs page** (`/jobs`): all lanes across the engines, sorted by due date with honest paging
  (#980), filters for engine, due window, definition, exception and element (#901, #979), stack
  trace, retry and fire per row (#922), retry of selected jobs (#981), saved and shared views
  (#982).
- **Cases page** (`/cases`) (#905), a Definitions page that shows which definitions fail most
  (#912, #913), and filters in the URL on every list page (#865 to #917). The Running count on
  the Cases page opens a list of the case instances (#991).
- **Tasks**: an unassigned task shows its candidate users and groups (#992).
- **Search**: "business key contains" ignores upper and lower case on Flowable 7.1 and 8.0. On
  older engines it still counts, and the result names those engines (#997). The header box leads
  with the business-key search when no id matches (#998).
- **Outbound**: a signed incident webhook, off unless configured (#949, #950, #951), with a
  digest in a storm; a resolve is always sent on its own (#978), and an acknowledged error group
  that grows again is reported (#977). Fleet and incident gauges with alert rules (#946, #947).
- **Links to your logs and traces** per engine, editable in the engine form, with the instance
  id and a time window around the failure (#948, #976).
- **Why an instance waits or fails**: a waiting line in the header (#872), the exception class
  and the deepest cause in the error banner (#960, #961), current activity in search results
  when you filter by definition (#891).
- **Retry tells the truth**: the outcome stays visible, and a retry that fails again is shown
  (#849), also in the audit log (#1000). The result of a group retry or a history delete shows
  where it was started (#994).
- **Housekeeping** names the engines that lose history, lists the first matches, offers "starts
  with" for the business key, and mentions production only when a production case matches (#993).
- **Audit log** names the target of configuration actions, such as the protected instance (#995);
  "Copy for ticket" includes the latest note and actions (#999). Copy buttons say when the browser
  refused, and saved views can be removed on the search page (#1004).
- **Migration**: on Flowable 8.0 the engine's own validation is shown next to the static check
  (#967, #968, #969); a changed multi-instance setup is a finding (#970).
- **Usability and accessibility**: grouped navigation that folds on narrow screens (#870, #932,
  #957), Help and "Your access" (#933, #934), WCAG 2.2 AA target sizes, focus and contrast (#955,
  #956), dark theme fixes (#927, #928, #983, #988), no internal ids in texts (#958, #975).
- **Security**: scripts only from the same origin (CSP) in nginx and the BFF (#941, #974); CVE
  fixes through Spring Boot 4.2.1 (#827, #925). The published v0.12.0 images still carry
  CVE-2026-118028 and CVE-2026-59414.
- **Fix**: editing an engine in the admin form no longer deletes its tenant pin, timeouts,
  limits and alarm thresholds (#987), and the engine lists keep their order after an edit (#1001).
- `docs/CONFIGURATION.md` lists every setting (#939, #940).

### Upgrade notes

- **Check engines you edited in the admin form before this version.** Each save deleted the
  tenant pin, timeouts, limits, alarm thresholds and log link of that engine (#987, #976). Set
  them again where they are missing. Without its tenant pin an engine shows all tenants.
- **Log link templates need https on engines tagged `prod`** (#948). A configured `http` template
  on such an engine stops the start with the engine's name in the message; one already stored
  loads without the link and logs a warning.
- **CSP is enforced by default** (#880). Set
  `inspector.security.http.csp-report-only=true` to observe first; details in
  docs/IDP-SECURITY.md.
- **Engine B of the shipped configuration is tagged `prod`** (#984). Set
  `INSPECTOR_ENGINE_B_ENVIRONMENT=dev` before the first start to change it. An installation with
  a stored engine registry keeps its tags.
- **Error texts changed, problem codes did not** (#975). A search in the audit log for an id such
  as `R-SAFE-05` finds only entries from before the upgrade.
- **Saved views belong to a page** (#982). Existing views stay views of the search page. API
  clients of `/api/views` and `/api/team-views` should read the new `page` field.
- **The audit CSV has a new last column `target`** (#995). An import with a fixed column count needs
  a change.
- **Database roles**: if you use `deploy/sql/audit-roles.sql`, run it again after the upgrade; it
  now covers every operational table (#918).
- Schema: V30 to V33, applied at start.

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
