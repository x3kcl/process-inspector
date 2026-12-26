# ⚙️ OPERATIONS — running the Inspector itself

The spec protects the *engines* (do-no-harm); this doc applies the same principles to the
Inspector — the single most credentialed box in the estate and the tool that must be up
during exactly the incidents that take other things down. Register IDs: R-OPS-*, R-AUD-*,
R-SAFE-06/07 (REQUIREMENTS-REGISTER.md).

## 1. Health semantics (R-OPS-01)
- **Liveness** = JVM/process only. **Readiness** = Postgres migrated+reachable, registry
  parsed. **Engine reachability is NEVER a readiness component** — an Inspector with all N
  engines down is READY and serves the triage page with N error envelopes. Engine state
  surfaces only via `/api/engines`, the health strip, and metrics.

## 2. Telemetry (R-OPS-02, R-AUD-04)
> **Implementation status (P1 #12 / Q1, 2026-07-10; issue #96, 2026-07-13).** `/actuator/health`
> (+ liveness/readiness probes) and `/actuator/prometheus` are **live** — actuator +
> micrometer-prometheus are real dependencies. **Emitted (free from the registry):**
> `resilience4j_circuitbreaker_state` + bulkhead metrics, Hikari pool, HTTP-server timings,
> JVM/virtual-thread metrics. **Emitted (issue #96, hand-wired at named sites — verified against a
> real scrape, not assumed):** `audit_insert_failures_total` (tagged `site`), per-engine fan-out
> latency (`engine_fanout_duration_seconds`, tags `engineId`/`leg` — ONE instrumentation site, the
> `GuardedCaller` chokepoint every facade call runs through), `sse_emitters_active` (gauge) +
> `sse_emitter_errors_total` + `sse_emitter_disconnects_total` (counters; issue #624 — a client
> that went away counts once as a disconnect, any other send failure once as an error), `bulk_jobs_running` (gauge) + `bulk_item_outcomes_total`
> (counter, tagged `state`, tallied once per finished job). **Structured JSON logs** (gated on the
> `oidc` production profile — dev/test/it-* stay human-readable) **and correlationId MDC
> propagation across the virtual-thread fan-out** (`MdcPropagatingExecutors`, swapped into every
> `Executors.newVirtualThreadPerTaskExecutor()` call site) are **built**. **`GET /api/diag`
> (door gate: ADMIN on at least one engine) is built**: breaker states, cache AGES (triage
> dashboard + leak-views), bulk permit-pool saturation, the last 20 engine-call failures with
> correlationIds, build info (absent outside a `mvn package` build). Per-engine sections
> (breakers/permits/recent-errors) are filtered to engines the caller actually holds ADMIN on —
> same coarse-door/fine-item shape as the operations log (`AuditController#payloadVisible`); a
> per-engine-scoped ADMIN never sees another engine's diagnostics through this endpoint.
> `RecentEngineErrors` truncates captured exception messages to 500 chars (a malformed/wire-shape-
> drifted response can otherwise embed a body snippet via Jackson's deserialization-failure
> message). **Remaining gap, honestly not built:** triage-cache **hit rate**
> (age is emitted; a hit/miss ratio needs `Caffeine.recordStats()` + a Micrometer binder — outside
> issue #96's stated scope) and `/api/diag`'s "targeted per-composite-ID derivation tracing with
> 15-min TTL" (a materially bigger feature layering a cached trace view on the EXISTING
> `EngineCallRecorder`, itself only wired for on-demand "Explain this status" re-derivation today —
> tracked separately, not claimed here).
- `/actuator/prometheus` (`METRICS` grant or fleet ADMIN — see "Scraper account" below). Metric set: `audit_insert_failures_total`,
  `engine_fanout_duration_seconds` (tags `engineId`,`leg`), `resilience4j_circuitbreaker_state`,
  `sse_emitters_active` + `sse_emitter_errors_total` + `sse_emitter_disconnects_total`, `bulk_jobs_running` +
  `bulk_item_outcomes_total`, `oidc_login_failures_total`, `snapshot_last_success_seconds`,
  `audit_retention_purge_failures_total`, `action_outcomes_total` (tags `action`,`outcome`; one per audit row
  closed by a single action or a bulk envelope, counted after the row is saved; config events are not counted) +
  `audit_pending_swept_total` (PENDING rows the reconciler closed as `unknown`; these are not in
  `action_outcomes_total`), `incident_webhook_events_total` (tag `result`: `sent` or `failed`; one per incident
  webhook delivery, single event or digest), `health_probe_cycle_seconds` (one health cycle over all engines; at most
  `inspector.health.probe-parallelism` engines, default 8, are probed at once, and each probe reads the snapshot
  store with one aggregate query), the fleet gauges `inspector_engine_reachable` (tag `engineId`) +
  `inspector_engine_job_lane` (tags `engineId`,`lane`) + `inspector_incidents` (tag `state`) +
  `inspector_incident_oldest_open_age_seconds` (refreshed every 30 s from the cached health map and the incident
  ledger, no engine call; an engine that is unreachable or whose last probe is older than 2 minutes keeps
  `inspector_engine_reachable` at 0 and loses its lane series, and the age series is absent while no incident is open),
  Hikari pool, JVM/virtual-thread pinning. Triage-cache **hit rate**
  (as opposed to age, which `GET /api/diag` reports) remains TARGET, not wired.
- Structured JSON logs (the `oidc` profile only — see status note above); every request gets a
  `correlationId` (accept `X-Request-Id` or generate), MDC-propagated across the virtual-thread
  fan-out via `MdcPropagatingExecutors` (a drop-in executor swap — MDC does not auto-inherit,
  confirmed with a dedicated propagation test), logged on every engine call, persisted on every
  audit row, returned in every error envelope and UI toast. Never log secrets or variable
  payloads at INFO.

**Stable JSON fields (#471).** Present on the `oidc` encoder. Names do not change without an
OPERATIONS edit. `correlationId` is the request id (the issue text's `requestId`). `traceId`
is present only when tracing is enabled.

| Field | Stable | Meaning |
|---|---|---|
| `correlationId` | yes | Request id. MDC, response header, audit row. |
| `traceId` | yes, when tracing is on | W3C trace id from Micrometer. Empty when tracing is off. |
| `level` | yes | Log level. |
| `logger` | yes | Logger name. |
| `application` | yes | Always `process-inspector`. |
| `engineId` | when the line is an engine call | Engine slug. Not on every line. |
| `actor` | when the line is an audit/security event | Acting user. Not a free-form request field. |

Never a secret, a variable value, or an exception body that embeds a payload. That rule is
DATA-CLASSIFICATION. The shipper example is `deploy/observability/vector.toml`. A corrective-action
query against the JSON is `application="process-inspector"` and a verb field on the audit log,
not on every line.

**Scraper account (#772).** `/actuator/prometheus` and `/actuator/info` answer only a principal
holding the `METRICS` fleet grant or ADMIN on every engine and tenant; anyone else signed in gets
`403`, an anonymous scrape `401`. Health, liveness and readiness are unchanged (open).

| Endpoint | Before #772 | After #772 |
|---|---|---|
| `/actuator/health`, `/health/liveness`, `/health/readiness` | anyone | anyone (unchanged) |
| `/actuator` (links root) | any signed-in | any signed-in (unchanged) |
| `/actuator/prometheus` | any signed-in | `METRICS` or fleet ADMIN |
| `/actuator/info` (build info) | any signed-in | `METRICS` or fleet ADMIN |

Giving a scraper the grant:
- **Dev / demo ladder (`!oidc`).** Basic-auth as the built-in `metrics` user (password
  `INSPECTOR_DEV_PASSWORD`) — it holds only `METRICS`. The `admin` user also reads metrics
  (fleet ADMIN); `viewer` no longer does. `deploy/prometheus/prometheus.demo.yml` scrapes as
  `metrics`.
- **`oidc`, file mapping.** Set `INSPECTOR_METRICS_GROUP` (`inspector.security.metrics-group`)
  to the IdP group of the scrape identity. Unset = no group confers `METRICS` (no default name).
- **`oidc`, DB mapping.** An `ACCESS_ADMIN` adds a fleet grant `METRICS` for the group on
  `/admin/access` (or `POST /api/admin/access/grants` with `type: fleet`, `fleetGrant: METRICS`);
  a fleet create is four-eyes, then audited `grant-add`. The first DB seed imports a configured
  `metrics-group` as a `file-seed` row. V29 widens the `group_fleet_grant` CHECK to allow it.

The `oidc` chain has no Basic auth, so a non-browser scraper still needs a session the IdP issued
(unchanged by #772).

**Upgrade note (#772).** A deployment that scrapes with an account holding no `METRICS` grant —
including a ladder VIEWER/OPERATOR or an engine-scoped ADMIN — gets `403` from the first release
carrying #772. Grant `METRICS` to the scrape account before upgrading, or the
`AuditInsertFailures`/fan-out alerts go silent behind a failing scrape.

**Dashboards (#469).** `deploy/grafana/dashboards/` holds fleet, BFF, and operations.
`docker compose --profile observability up` from `docker/` starts Prometheus (scraping as the
`metrics` user, password from `INSPECTOR_DEV_PASSWORD`), Grafana with anonymous view on `127.0.0.1:3000`, an
OpenTelemetry collector, and Jaeger. The three dashboards are provisioned. They read the
metrics above. Cache hit rate is still not a meter, so it is not a panel.

**Observability pack (#943).** Every GitHub Release carries `process-inspector-observability.tar.gz`
(`scripts/observability-bundle.sh`: `git archive` of `deploy/prometheus/` and `deploy/grafana/`
as whole directories, so a rule file or dashboard added later ships without a change to the
script; the rule unit test and the demo scrape config stay out). Using it without a clone:

```bash
curl -fsSLO https://github.com/x3kcl/process-inspector/releases/latest/download/process-inspector-observability.tar.gz
tar -xzf process-inspector-observability.tar.gz && cd process-inspector-observability
```

- `deploy/prometheus/alert-rules.yml`: load it through `rule_files` of your Prometheus. The rules
  select `job="process-inspector"`, so keep that job name.
- `deploy/prometheus/prometheus.sample.yml`: a scrape job for `/actuator/prometheus` with a
  placeholder target and a `password_file`. Prometheus has to reach the BFF itself on port 8080
  (neither the web container nor the production proxy publishes `/actuator`), and the account needs
  the `METRICS` grant ("Scraper account" above). It uses Basic auth, so it fits the dev sign-in
  ladder as it stands; the `oidc` chain has no Basic auth.
- `deploy/grafana/dashboards/*.json`: import them, or mount the folder at
  `/var/lib/grafana/dashboards` together with `deploy/grafana/provisioning/` at
  `/etc/grafana/provisioning`. The provisioned datasource has the uid `prometheus` and points at
  `http://prometheus:9090`; change the URL in `provisioning/datasources/prometheus.yml` when your
  Prometheus has another address.

**System info (#509, #510).** `GET /api/engines/{id}/system` returns version, schema properties, and table counts. A viewer gets the version line only. `management/tables` answers a bare JSON array (observed on 6.8.0 and 7.1.0), not the paged `data` envelope (#627). A section the engine refuses, or answers with no tables, is listed under "Unavailable" and logged once per load as a WARN naming the section, the engine id, and the cause (`System info section 'tables' unavailable for engine …`). Copy and download live on `/admin/engines/{id}/system`. Executor numbers appear only when the registry row's `metrics_url` is set and passes the egress check. Otherwise the page says the engine does not expose them. A scrape that lacks `flowable_jobs_async_total{type="rejected"}` does not invent a zero.

**Throughput (#508).** The strip compares root starts over 10 minutes, 1 hour, and 24 hours with the median of earlier windows of the same width. Tasks and CMMN case starts are the 10-minute tile. Before one full earlier window exists the tile reads "(no typical value yet)"; no samples at all reads "not counted yet".

**Health advisor (#511).** The strip shows OK / WARN / CRIT from sampled signals: unreachable, oldest executable job over 5 minutes, overdue timers, history backlog over 5 minutes, and a drop in root starts versus the median of recent snapshot windows. A warning clears only after two quieter probes. Thresholds match R-NFR-04 (5 minutes). Executor pool gauges are not on this banner until an engine metrics URL exists (#510).

**Tracing (#470, #564, #565).** Off unless `INSPECTOR_TRACING_ENABLED=true` and
`OTEL_EXPORTER_OTLP_ENDPOINT` is set. Default sample is 1% (`INSPECTOR_TRACING_SAMPLE`).
Reads are span `engine.call`, tagged `engineId` and `leg`. Corrective actions are span
`engine.corrective`, tagged with those plus `verb`, and are always sampled. No variable
values on a span. Jaeger UI is `http://127.0.0.1:16686` when the observability profile is up.
Compose cannot attach env to `backend` only for that profile, so tracing stays off until the
same command sets the collector URL:

`INSPECTOR_TRACING_ENABLED=true OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318/v1/traces docker compose -f docker/docker-compose.demo.yml --profile observability up`

The published demo image does not contain `engine.corrective` until the next image build.
A search on that image can show `engine.call` children only. Build the backend locally to see
the verb span.
- ADMIN diagnostics `GET /api/diag` (v1.x): breaker states, cache AGES, permit-pool saturation,
  last-N engine errors with correlationIds, build info. Door gate is "ADMIN on at least one
  engine"; per-engine sections are then filtered to engines the caller holds ADMIN on (see status
  note above). Targeted per-composite-ID derivation tracing with a 15-min TTL is NOT built (see
  status note above).

## 3. Who watches the watcher (R-OPS-03)
The Inspector is probed by **external** monitoring. Alert rules (issue #96,
`deploy/prometheus/alert-rules.yml` — liveness, `AuditInsertFailures`,
`AllCircuitBreakersOpen`, `SseEmitterErrorsSpiking`, `SseDisconnectChurn` (#624), and
`DatabaseConnectionTimeoutsSpiking` as the honest proxy for Postgres-unreachable now fire off metrics this app emits;
`InspectorReadinessFailing`/`DiskSpaceHigh` are written but need an exporter this repo does not
deploy — `blackbox_exporter`/`node_exporter` — see `deploy/README.md`), referencing the same
contract metric names: `InspectorDown` (liveness probe), readiness failing
>2m, `audit_insert_failures_total > 0`, Postgres unreachable, disk >80%, SSE emitter errors
spiking (BFF-side send failures only, issue #624), SSE streams cut and reconnecting in a loop
(`SseDisconnectChurn` — where a proxy fault now shows), **all circuits open simultaneously** (an inspector-side egress problem, not N engine
failures). No monitoring STACK (Prometheus/Alertmanager) is deployed by this repo's
`docker/*.yml` — the rule file is the contract to hand to whichever one scrapes
`/actuator/prometheus` in a real deploy. Paging route: the workflow platform team. Degraded
mode: design principle 5 IS the fallback — the runbook carries direct-cURL recipes for the top
verbs (see §7).

**Monthly adversarial review — retired 2026-10-21 (#452).** The cloud routine
`trig_01CKRinRd9fXRFFguDt3Gn9Y` (cron `0 6 1 * *`) fired on 2026-08-01, 09-01 and 10-01 and
produced no `docs/reviews/MONTHLY-REVIEW-*.md` and no pull request. Each run ended on the
usage-limit error. Repairing it (a cheaper rotating seat, a later clock, a newer model) still
depends on a budget that already failed three months running, so the routine is retired rather
than rescheduled. Follow-ups from here are the open `maturity-2026-10` issues. This session
cannot delete the trigger through the automations API; the owner deletes
`trig_01CKRinRd9fXRFFguDt3Gn9Y` in the Cursor automations UI. Until that click, a firing run
that again hits the usage limit changes nothing in the repo.

## 4. Availability & recovery (R-OPS-04)
RTO ≤ 15 min: IaC/one-command redeploy, image pinned by digest, registry YAML + secrets in
version-controlled/secret-managed form. Postgres runs **external to the BFF host** in the
target-state prod topology (never co-fate-shared). Flyway: forward-only, no down-migrations,
backup before migrate; recovery from a bad migration = restore + roll forward.

**Backup posture — honest current state (P0 #4/Q4; PITR tooling #201; Docker-native
#201-followup).** The BFF's Postgres holds the 400-day audit chain (revFADP); its retention +
legal-hold machinery guards data that must not be lost. The shipping mechanism is a **nightly
logical dump** — the `audit-backup` compose service (`docker/docker-compose.demo.yml`,
`pg_dump -Fc` over the network to the named Docker volume `inspector-logical-dumps`,
checksummed, retention-pruned), scheduled **internally** via busybox crond (no host systemd
timer, no host bind-mount). That makes the honest **RPO the schedule interval (24 h)** — this
first closed the "no copy at all" gap (the demo ran on a single docker volume). The restore
drill is **executable, not aspirational**: `deploy/restore-drill.sh` restores the latest dump
from that volume into a throwaway Postgres and asserts `audit_entry` came back partitioned with
its partitions and rows — run it after wiring the backup and on a calendar cadence.
(`deploy/backup-audit-db.sh` + `deploy/systemd/pi-audit-backup.*` — the original host-systemd
mechanism — are superseded for this repo's Compose-based demo; kept for a non-Compose
deployment style, see `deploy/README.md`.)

**Continuous WAL capture / PITR — tooling shipped, not yet activated in prod
(#201-followup).** The other half of a real PITR setup now exists as fully Docker-native code:
the `wal-receiver` compose service streams WAL continuously via `pg_receivewal` (replication
protocol against `postgres:5432`, backed by a permanent physical replication slot so Postgres
retains WAL for however long the receiver is down) into the named volume
`inspector-wal-archive` — replacing issue #201's `archive_mode`/`archive_command` mechanism
entirely (removed from the `postgres` service's config; `pg_receivewal` needs only
`wal_level=replica`). The `audit-basebackup` service takes the weekly PHYSICAL base backup a
WAL replay needs as its anchor (a logical `pg_dump` cannot be replayed forward through WAL —
the two mechanisms are incompatible), to the named volume `inspector-basebackups`. Both connect
over the network with password auth, needing a `pg_hba.conf` override
(`docker/backup/postgres/pg_hba-demo.conf`) the upstream Postgres image doesn't ship by default
for replication connections. `deploy/pitr-drill.sh` proves the whole chain by restoring a base
backup (from the volume) and replaying archived WAL (from the volume, mounted read-only) via
Postgres 16's current recovery mechanism (`recovery.signal` + `restore_command`), either to
"everything available" or an explicit `--target-time`.

**This was rehearsed end-to-end against disposable `docker compose` infrastructure (its own
throwaway Postgres plus the three new services), built and torn down solely for that
verification** — including the property that matters most for a long-lived streaming service:
`wal-receiver` was killed mid-stream, more WAL was generated on the source while it was down,
and it was restarted — resuming with **zero gap and zero duplicate/corrupt segments**
(confirmed via `pg_waldump` on the affected segments and `pg_replication_slots.restart_lsn`
holding the floor throughout the outage). `pitr-drill.sh` was proven in both "replay
everything" and `--target-time` modes against the new volume-based storage, and
`restore-drill.sh` against the new logical-dump volume. **It has deliberately NOT been
activated against the live demo container** — see `deploy/README.md`'s "Activating Docker-native
backups" for the exact (human-run, separately confirmed) turn-on steps. Because the drill has
only run against disposable test infrastructure and not against real accumulated production WAL
history, the honest RPO claim **stays 24 h** until that live drill has actually run — this
section will be updated again once it has.

## 5. Deploys (R-OPS-05, R-SEM-16/17)

### Dev-ladder sign-in (non-`oidc` deploys, e.g. the demo)

Without the `oidc` profile the BFF signs users in against its built-in ladder (`viewer`,
`responder`, `operator`, `admin`, `registry-admin`, `registry-admin-2`, `access-admin`,
`metrics`). Passwords:

| Property (env) | Meaning |
|---|---|
| `inspector.security.dev-password` (`INSPECTOR_DEV_PASSWORD`, or `INSPECTOR_SECURITY_DEVPASSWORD` which wins) | The private password. Unset = `dev`, acceptable only on a loopback-bound local stack. |
| `inspector.security.public-password` (`INSPECTOR_SECURITY_PUBLICPASSWORD`) | Optional public password. |
| `inspector.security.public-users` (`INSPECTOR_SECURITY_PUBLICUSERS`, comma list) | The users that sign in with the public password. |
| `inspector.security.public-login-hint` (`INSPECTOR_SECURITY_PUBLICLOGINHINT`) | `true`: the sign-in page names the public users to everyone (`GET /api/signin-hint`, open before sign-in). It never shows a password. Default `false`: the endpoint is a 404. |

Both public settings unset: every user has the private password. Both set: a listed user signs
in with the public password ONLY, every other user with the private one ONLY. Startup fails when
only one of the two is set, when a listed name is not a ladder user, when the public password
equals the private one, or when the private password is not set explicitly (the unlisted users
would otherwise fall back to `dev`). Passwords are compared in constant time. Publish only users
whose actions stay inside the engines' own data (`viewer`, `responder`, `operator`): `admin`
deletes deployments and releases audit legal holds, `registry-admin`/`registry-admin-2` retarget
engines, `access-admin` reads the access configuration.

### Incident webhook (P-71a)

Off by default. When configured, the BFF posts one JSON event per incident-ledger transition
to one URL: `OPEN` (a new failure class), `REGRESSED` (a resolved class is back), `RESOLVED`
and `REOPENED` (a human undid a resolve that was already announced). One more event is not a
ledger transition: `GREW` (P-71c), when an acknowledged error group grew past its acknowledged
count by the resurface threshold (`inspector.triage.ack-resurface-threshold-pct`).

| Property (env) | Meaning |
|---|---|
| `inspector.incident-webhook.url-ref` (`INSPECTOR_INCIDENT_WEBHOOK_URL_REF`) | NAME of the env var that holds the webhook URL. |
| `inspector.incident-webhook.secret-ref` (`INSPECTOR_INCIDENT_WEBHOOK_SECRET_REF`) | NAME of the env var that holds the HMAC secret. |
| `inspector.incident-webhook.egress-allowlist` (`INSPECTOR_INCIDENT_WEBHOOK_EGRESS_ALLOWLIST`, comma list) | Host globs and CIDRs the webhook may reach. Its own list: the engine allowlist does not count. Empty permits nothing. |
| `inspector.incident-webhook.egress-ports` (`INSPECTOR_INCIDENT_WEBHOOK_EGRESS_PORTS`, comma list) | Allowed ports. Empty: any port on an allowlisted host. |
| `inspector.incident-webhook.link-base-url` (`INSPECTOR_INCIDENT_WEBHOOK_LINK_BASE_URL`) | Public URL of this inspector, for the deep link in the payload. Empty: no link. |
| `inspector.incident-webhook.storm-cap-per-minute` (`INSPECTOR_INCIDENT_WEBHOOK_STORM_CAP_PER_MINUTE`, default 20) | Single opening events per minute before the pending ones go out as one digest; also the most `RESOLVED` events per cycle. 0: no digest. |

Rules:

- The URL and the secret are read from the environment only. They are never written to a
  log, an API response or an audit row; logs name the env var. There is no endpoint: a change
  needs a restart.
- Both refs unset: off. One ref unset, or a ref whose env var is empty: off, with a boot
  warning (`INCIDENT_WEBHOOK_DISABLED`).
- The URL must be `https`, carry no credentials in the user-info part, match the allowlist and
  resolve to a public address (the prod rules of the engine SSRF guard, no dev escape). Plain
  `http` is not accepted, also not on a LAN. A URL that fails this stops the boot and the
  message names the env var and the rule. A host that only does not resolve yet does not stop
  the boot. The check runs again before every try and pins the address
  (`INCIDENT_WEBHOOK_TARGET_REJECTED` when it fails then).
- Sending: at most three tries per event, 2 s connect and 3 s response timeout each, redirects
  are not followed. A 5xx answer or an I/O error is tried again at once; any other non-2xx
  answer fails without another try (`INCIDENT_WEBHOOK_FAILED`, with the dedup key and the
  status only).
- At most one event per episode and transition. The sent-marker is a column on
  `incident_episode` (V30), stamped after a 2xx answer: a restart does not re-send. A crash
  between the answer and the stamp re-sends once with the same `dedupKey` (at-least-once).
- `GREW` is sent at most once per acknowledgement (marker on `error_group_ack`, V31);
  acknowledging the group again allows one more. It is read from the acknowledgement and the
  ledger's last observation, no engine is asked. Not sent for a resolved incident (its return is
  `REGRESSED`), for a group not observed since it was acknowledged, or for one last observed more
  than 24 hours ago. It has no counterpart: when the group shrinks again nothing is sent.
  An acknowledged group that is already past its count when the hook is switched on is announced.
- Transitions are picked up on the next sampler cycle (`inspector.snapshot.sample-interval`),
  on a thread of their own: a hanging receiver does not slow the ledger. A failed event ends
  the cycle's run and is tried again on the next one. An event that could not be delivered
  within 24 hours is given up. Episodes that existed before V30 are not
  announced; a resolve of an episode that was live then is.
- Storm cap (P-71b): at most `storm-cap-per-minute` single opening events (`OPEN`,
  `REGRESSED`, `REOPENED`, `GREW`) per minute (the minute starts with the first cycle after
  the last one ended). When a cycle finds more pending openings than the minute has left, it
  sends ONE digest event for all of them (up to 500 new episodes and 500 reopens per cycle,
  and every grown group) instead of the single events; their markers are set only after the
  digest got a 2xx answer, so a failed digest loses nothing. With the cap at 0 there is no
  digest and a cycle sends up to 20 events.
- `RESOLVED` is never put into a digest (P-71d): every resolve is a single event, sent after
  the openings of its cycle, at most `storm-cap-per-minute` per cycle; the rest follows on the
  next cycles. Resolves do not use up the cap of the openings.
- Every delivery result is counted in `incident_webhook_events_total{result="sent"|"failed"}`
  (a single event or a digest counts once, after its last try). The alert
  `IncidentWebhookFailing` fires on failures (RUNBOOK §7).
- With the sampler off (`inspector.snapshot.enabled=false`) nothing is sent.

Payload (the complete list; nothing else is ever added without a change to
DATA-CLASSIFICATION §1):

| Field | Content |
|---|---|
| `dedupKey` | `<incidentId>:<episodeId>:<TRANSITION>`. The same key twice is the same event. A second resolve or reopen of one episode repeats its key; `occurredAt` tells them apart. For growth: `<incidentId>:ack-<ackId>:GREW`. |
| `transition` | `OPEN`, `REGRESSED`, `RESOLVED`, `REOPENED` or `GREW`. |
| `state` | The incident's state when the event was built. |
| `signatureHash`, `exceptionClass` | The failure class (`exceptionClass` may be null). |
| `message` | The normalized message (literals replaced), not a raw sample. |
| `total`, `countsByEngine`, `engineIds` | Last observed total, the total per engine, the engine ids. |
| `link` | `<link-base-url>/incidents/<id>`, or null. |
| `occurredAt` | ISO-8601: episode start (`OPEN`, `REGRESSED`), episode end (`RESOLVED`), when the reopen was noticed (`REOPENED`), or the observation that showed the growth (`GREW`). |

Digest payload (the complete list; it carries no message, exception class or engine id):

| Field | Content |
|---|---|
| `dedupKey` | `digest:<occurredAt>`. |
| `transition` | Always `DIGEST`: how a receiver tells a digest from a single event. |
| `total`, `counts` | Transitions in this digest, and the same per transition (`OPEN`, `REGRESSED`, `RESOLVED`, `REOPENED`, `GREW`; 0 included, `RESOLVED` is always 0). |
| `incidentCount`, `incidentIds` | Distinct incidents in this digest, and the ids of the first 10. |
| `episodeKeys` | `<incidentId>:<episodeId>` of the first 100 episodes in this digest. A grown group is counted but has no entry: no resolve follows it. |
| `episodeKeysOmitted` | How many more episodes the digest covers but does not name; 0 when `episodeKeys` is complete. |
| `link` | `<link-base-url>/incidents`, or null. |
| `occurredAt` | ISO-8601: when the digest was built. |

Receivers and the digest: a digest replaces the single opening events of its cycle; they are
not sent later. Each episode's `RESOLVED` still arrives as a single event. A receiver that opens
and closes its own alerts opens one per entry of `episodeKeys`: the later `RESOLVED` has the
`dedupKey` `<that key>:RESOLVED`. Above 100 episodes `episodeKeysOmitted` says how many openings
are not named: a `RESOLVED` whose key the receiver does not know belongs to one of them and can
be dropped, and the incident list (the `link`, or `GET /api/incidents`) shows what is open now.
To get single events only, set `storm-cap-per-minute=0`: no digest, at most 20 single events per
cycle, the rest on the next cycles.

Signature (scheme `v1`): `X-Inspector-Timestamp` is the send time in epoch seconds;
`X-Inspector-Signature` is `v1=` plus the lowercase hex HMAC-SHA256, keyed with the secret, of
`<timestamp>.<raw body>`. A receiver recomputes it over the raw bytes, compares in constant
time and rejects a timestamp more than 300 seconds from its own clock. Test vector: secret
`test-secret-do-not-use`, timestamp `1767225600`, body `{"dedupKey":"7:3:OPEN"}` give
`v1=c73f7efb0b3b7a4ce6e2f6214381633ec876df3ac3b257f23fca0d801d8718e6`
(`IncidentWebhookEventTest`). In a shell:

```bash
expected="v1=$(printf '%s.%s' "$timestamp" "$body" | openssl dgst -sha256 -hmac "$secret" | sed 's/^.* //')"
```

**Recipe: ntfy.** ntfy does not check the signature; its access token protects the topic, so
the token is part of the URL and the URL is the secret to guard. The template parameters turn
the JSON into a readable notification; braces must be percent-encoded (`%7B`, `%7D`), a URL
with raw braces is rejected as malformed.

```bash
INSPECTOR_INCIDENT_WEBHOOK_URL_REF=PI_HOOK_URL
INSPECTOR_INCIDENT_WEBHOOK_SECRET_REF=PI_HOOK_SECRET
INSPECTOR_INCIDENT_WEBHOOK_EGRESS_ALLOWLIST=ntfy.example.com
INSPECTOR_INCIDENT_WEBHOOK_LINK_BASE_URL=https://inspector.example.com
# auth = base64url of "Bearer <ntfy token>" without padding (ntfy docs, "query param")
PI_HOOK_URL='https://ntfy.example.com/inspector?auth=<base64url>&tpl=yes&t=%7B%7B.transition%7D%7D%3A+%7B%7B.message%7D%7D&m=%7B%7B.total%7D%7D+failing.+%7B%7B.link%7D%7D'
PI_HOOK_SECRET=<32 random bytes, e.g. openssl rand -hex 32>   # required even though ntfy ignores it
```

A digest has no `message`: with this template its title reads `DIGEST:` plus ntfy's rendering
of the missing field; `total` (transitions in the digest) and `link` (the incident list) are
filled. With `storm-cap-per-minute=0` only single events arrive.

A self-hosted ntfy must be reachable by `https` on a public address; an ntfy that is only
on the LAN needs the relay below in front of it.

**Recipe: generic relay.** For Slack, Teams, PagerDuty or a LAN-only target, put a small relay
of your own in between: it verifies the signature as above, drops a `dedupKey` it has seen in
the last 10 minutes, maps the fields to the target's format and answers 2xx only once the
target accepted (a non-2xx answer makes the Inspector try again). Point `url-ref` at the relay
and allowlist the relay's host only. Map `OPEN`/`REGRESSED`/`REOPENED` to "trigger" and
`RESOLVED` to "resolve", keyed by `<incidentId>:<episodeId>` (the `dedupKey` without its last
part). Forward `GREW` as an informational message: no "resolve" ever follows its key.
Transition `DIGEST`: its own `dedupKey` is `digest:<occurredAt>` and has no incident or episode
part. Either map each entry of `episodeKeys` to "trigger" under that key, or forward the digest
as one informational message; the single `RESOLVED` events arrive in both cases, so let the
relay ignore a "resolve" for a key it never opened (see "Receivers and the digest" above).

### Inspector knobs rejected at boot (#476)

The reference of every bound `inspector.*` key is [CONFIGURATION.md](CONFIGURATION.md), generated
from the configuration metadata of the build (`bash scripts/config-doc.sh`; `--check` fails on a
stale page, `--require-descriptions` on a key without a description). A new key needs a Javadoc
`@param` on its record, or an entry in
`backend/src/main/resources/META-INF/additional-spring-configuration-metadata.json`, which also
holds the code defaults.

A value outside these ranges fails startup and the message names the property. Null keeps the
code default. `inspector.triage.refresh-min-interval-s` is not checked (zero or negative disables
the throttle). `self-heal-floor` must be in `[0, 1]`. `burst-exit` must be `<= burst-onset` (both
`>= 1`). `mttr-clamp-low` must be `<= mttr-clamp-high` (both `>= 0`). Durations:
`recency-half-life`, `burst-window`, `self-heal-horizon`, and `hierarchy-plan-max-age` are at least
one second; `model-ttl`,
`snapshot.sample-interval`, and `incidents.quiet-window` must be positive; `snapshot.bucket-width`
is at least one second and is not ordered against the sample interval. A burst window shorter than
`model-ttl` only logs a warning. Counts and caps: `fanout-parallelism`, `hierarchy-max-depth`,
`arrivals-window-days`, `min-closed-episodes`, `engine-permits`, `regression-min-count`, both
`retention-days`, `list-cap`, `selfheal.window-days`, `floor`, `dwell-cycles`, and per-engine
`max-page-size`, `dlq-scan-cap`, `deep-paging-max-depth`, `connect-ms`, `read-ms`, `write-ms` are
at least 1. `cache-ttl-s` is at least 1. `stacktrace-sample-cap`, `ack-resurface-threshold-pct`,
`resurface-floor-pct`, the resurface budget, `stagger-ms`, both circuit-pause knobs, both SSE
knobs, and `overdue-timer-grace-s` are at least 0 (those percents are not capped at 100).
`burst-weight` is greater than 0. `auth.type` is required when an `auth` block is present.
Advisory alarm minutes are not checked.
`inspector.heat.sample-size` (default 200) and `inspector.heat.max-sample-size` (default
1000) are both in `[1, 1000]`, and `sample-size` must be `<= max-sample-size` (#784). The
definition heat view samples `sample-size` finished instances; a request's `?n=` is clamped to
`[1, max-sample-size]` (lower the clamp to cut a gather's 1 + N engine reads; it cannot be
raised past the owner-decided 1 000). The lane itself is `resilience4j.bulkhead.configs.aggregate`
(2 permits, 5 s wait) and `resilience4j.circuitbreaker.configs.aggregate` (base `engine`); its
latency shows as `engine_fanout_duration_seconds{leg="AGGREGATE"}`.

`server.shutdown=graceful` (30 s); SIGTERM emits a terminal SSE `shutdown` event (once SSE
exists) so clients reconnect instead of erroring. Deploy policy: single instance, accepted
window ≤2 min, announced in the support channel. Before planned restarts:
`POST /api/admin/drain` refuses new bulk jobs and reports running ones (v1.x). SPA/BFF skew
(**issue #265, built**): nginx serves `/index.html` with `Cache-Control: no-cache` (a stale
cached shell after a redeploy is the root cause of a stale asset manifest) and `/assets/*`
as `public, max-age=31536000, immutable` with a hard `try_files … =404` — a stale tab's
pre-redeploy hashed chunk request never falls through to the SPA shell's 200 (that 200-as-
HTML-for-a-.js-request was the cryptic failure mode). A dynamic-import failure on a lazy
route (`ChunkErrorBoundary`, one `errorElement` per lazy route in `main.tsx`) auto-reloads
the page ONCE — `sessionStorage`-guarded (`chunkErrorRecovery.ts`) so a genuinely broken
deploy can't loop reloads forever — and falls back to the standard `.error-banner` panel on
a second sighting. `/api/meta` + `X-Inspector-Version` skew-mismatch → non-blocking reload
banner remains NOT built (tracked separately from #265).
**Versioned image releases:** pushing a `v*` tag runs `.github/workflows/release.yml` on the
self-hosted runner — builds the three shipping images (BFF, web, and the demo seed for the release compose's `demo` profile) and publishes each to **both**
`docker.io/x3kcl/process-inspector-{bff,web,seed}` and `ghcr.io/x3kcl/process-inspector-{bff,web,seed}`
in one build (docker/metadata-action lists both names) (semver + `latest` for stable;
prerelease tags like `v1.2.3-rc1` publish only their literal version, never move `latest`,
and mark the GitHub Release as prerelease), then creates the Release with
`docker/docker-compose.release.yml` attached as the consumer quick-start (defaults to Docker
Hub; `PI_REGISTRY=ghcr.io/x3kcl` overrides). Auth: the workflow `GITHUB_TOKEN`
(`packages: write`) for ghcr, plus the `DOCKERHUB_USERNAME` / `DOCKERHUB_TOKEN` repo secrets
(a Read-&-Write Docker Hub access token) for Docker Hub. One-time after first publish: flip
every ghcr package to public visibility, and set every Docker Hub repo (auto-created on first
push) to Public.
The `backend` service of the release compose file has the same healthcheck as the production
one (`wget` on `/actuator/health`, 60 s start period), so `docker compose -f docker-compose.release.yml ps`
shows the BFF as `healthy` or `unhealthy`; no service waits on it (`scripts/release-healthcheck-selftest.sh`).
**Attestations:** both publish workflows sign a build-provenance and a CycloneDX SBOM attestation
for every pushed image (BFF, web, seed), under both registry names, and store them next to the
image (`.github/actions/attest-image`, `actions/attest` with `push-to-registry`). The job needs
`id-token: write` and `attestations: write` on top of `packages: write`; permissions are set per
job, the workflow level grants nothing, and `cut-release.yml` grants the same set to the
`release.yml` it calls. Every action in the two workflows and in the composite action is pinned to
a commit SHA with the version as a trailing comment (Dependabot's `github-actions` entry moves
both). Before the job goes on, `scripts/verify-image-attestations.sh <bff|web|seed> <digest>` runs
`gh attestation verify` four times per image (provenance and SBOM, `oci://ghcr.io/...` and
`oci://docker.io/...`, `--repo x3kcl/process-inspector`); in `release.yml` that is before the
GitHub Release is created. By hand, for any published tag or digest:
`gh attestation verify oci://docker.io/x3kcl/process-inspector-bff:<version> --repo x3kcl/process-inspector`
(add `--predicate-type https://cyclonedx.org/bom` for the SBOM). The runners need `gh`.
**Install smoke:** both publish workflows end the image part with `scripts/install-smoke.sh`
against the tag they just pushed, in two modes. `demo`: the release compose file alone in an empty
directory, `--profile demo`, then a bounded wait (`INSTALL_SMOKE_BUDGET`, default 600 s) until
`/api/me` answers 200 for `operator` and `/api/triage` has an error group with every engine
reachable. `prod`: `docs/INSTALL.md` with the Keycloak example, from the extracted production
bundle and nothing else: an env file with secrets that are random per run, a server certificate
from a throwaway CA (`PI_TLS`, `PI_TLS_DIR`, `PI_TLS_CA`), `--profile keycloak`, a smoke user
created with `kcadm.sh` in the groups `inspector-viewers` and `inspector-access-admins`. It is
content when `/api/me` answers 401 without a session, `/oauth2/authorization/oidc` redirects to
the realm, the Keycloak form signs the user in and `/api/me` then answers 200, `/api/triage`
answers 200 with a triage document, and `psql` as `inspector_app` has `DELETE` on `incident` but
is refused `DELETE` on `audit_entry` with SQLSTATE 42501. The plan's "non-empty triage page"
applies to `demo` only: the production stack has no engine, so its triage page is empty.
Compose project (`pi-smoke-s<slot>`, `pi-smoke-prod-s<slot>`) and host ports come from the runner
slot; the stack is removed on every path. The files of `prod` lie under `RUNNER_TEMP`, because
they are bind-mounted through the host's docker daemon. In `release.yml` both steps run before the
GitHub Release is created, so a release whose install does not come up is not announced (the
images are already pushed by then).
**Production bundle:** `release.yml` attaches `process-inspector-prod.tar.gz` to the GitHub Release
next to the quick-start compose file: `scripts/prod-bundle.sh` packs the committed
`docker/docker-compose.prod.yml`, `docker/prod/` and `deploy/sql/audit-roles.sql` under one folder
(`git archive`, so nothing untracked gets in). `docs/INSTALL.md` section 2 starts from this asset.
**Observability pack:** `release.yml` also attaches `process-inspector-observability.tar.gz`
(`scripts/observability-bundle.sh`, built before the GitHub Release step); contents and use are in
section 2, "Observability pack".
**Continuous edge builds:** every **green** merge-queue batch auto-publishes the same three
images to both registries as `:edge` + `:sha-<short7>` (`publish-edge.yml`; `workflow_run`-triggered
by the `ci` run on the `mq/**` batch branch, so a red batch never ships a build — the green-main
doctrine applied to publishing). The job waits (bounded, 5 minutes) until the queue has
fast-forwarded `main` to the batch commit, and publishes only when that commit is the `main`
head: a batch that never landed, or a re-run of an old batch run, publishes nothing.
A landing that bypassed the queue (admin bypass, RUNBOOK §0) has no batch run and therefore no
image: dispatch `publish-edge` by hand on `main` (Actions → publish-edge → Run workflow), which
publishes the current `main` head without the heavy checks having gated it. Between the queue
change of 2026-11-12 and this fix (#636) no edge image was built, because `ci` no longer ran on
`main`; `:edge` stayed at the 2026-10-23 build. Pinned release tags are never moved by edge builds.
**Docker Hub overviews:** each Docker Hub repo's Overview (long + short description) is
sourced from `docker/dockerhub/process-inspector-{bff,web}.md` and pushed by
`dockerhub-readme.yml` (peter-evans/dockerhub-description) on any main push that touches those
files or the workflow, and on demand (`workflow_dispatch`). It only rewrites metadata — never
builds an image — and uses the same `DOCKERHUB_USERNAME` / `DOCKERHUB_TOKEN` secrets (the
token needs Read & Write). ghcr derives its package README from the repo, so no sync is needed
there.
**Cutting a version without local git:** Actions → `cut-release` → Run workflow → pick
patch/minor/major. It refuses a `main` HEAD without a green `ci` run, computes the next
semver from the latest *stable* tag (prereleases never advance the baseline), pushes the
annotated tag, and *calls* `release.yml` as a reusable workflow — required because a
`GITHUB_TOKEN`-pushed tag never fires push triggers. Prerelease tags stay manual pushes.
**On the release day:** read the adoption numbers (compose-file downloads, unique visitors, stars)
and add the row to [ADOPTION.md](ADOPTION.md); GitHub keeps the visitor number for 14 days only.

## 6. The audit golden master, operationally (R-AUD-01/02/03)
- **Fail-closed**: tier ≥1 mutations are not issued if the audit INSERT fails; the error
  names Postgres.
- **Secret-name masking** (R-AUD-03, #741): values of variables whose name matches the built-in
  list are replaced by `«redacted»`. Add names with `inspector.secret-names.additional` (list;
  each 2-64 chars of letters, digits, `_`, `-`, a letter or digit at both ends; matched as a whole word or camelCase / snake_case
  segment, e.g. `iban` hits `customerIban`, not `ibanx`). Built-ins cannot be removed; a bad
  entry fails startup naming the property.
- **Audited reveal** (R-AUD-12, #743): `inspector.reveal.max-per-minute` (default 10, 1–1000,
  validated at startup) caps reveals per user per 60-second window; past it the user gets 429
  `reveal-rate-limited` and ONE `reveal-variable` row with outcome `failed`/429 per window.
  Reveals are audit rows `reveal-variable` (name, never the value); filter the Ops log by that
  action to review who saw which secret. The window is in memory, per BFF process (a restart resets it; N replicas allow N× the limit).
- DB role: INSERT/SELECT only (REVOKE UPDATE/DELETE) + guard trigger; per-row hash chain,
  **walked and recomputed by a verifier** (`GET /api/admin/audit/integrity`, ADMIN-only,
  itself an audited read — `AuditChainVerifier`, issue #304): it recomputes each row's hash
  in `seq` order (a bounded batch/keyset walk, never a full in-memory load) and reports the
  first mismatch/gap plus a summary (rows checked, partitions spanned), recognizing a
  retention-purge partition boundary via `AuditRetentionPurger`'s checkpoint config event
  rather than flagging it as a false positive. **What the chain actually proves:** unkeyed
  SHA-256 detects a row altered by anyone who cannot recompute the forward hashes — in
  practice, anyone without direct superuser write access to this Postgres — but NOT an actor
  with that level of access, who can disable the append-only guard trigger, alter a row, and
  re-derive every hash after it so the walk shows nothing wrong. The append-only DB guard +
  REVOKE + per-row chaining is the delivered mechanism; HMAC keying (closing the
  full-DB-write-access gap) is tracked separately (issue #311, PO-gated). Run the verifier
  periodically and after any Postgres restore (§5, RUNBOOK §5); monthly range partitions;
  retention default 400 days with an audited purge job; legal-hold procedure (suspend purge
  per engine/tenant/window). Engine history deletion is a separate ADMIN wizard (`POST /api/bulk/history`). It does not use the audit legal-hold table. Holds are `inspector.housekeeping.held-definition-keys` and `inspector.housekeeping.held-business-keys` (comma-separated; a business key ending in `*` is a prefix). A hold refusal writes `history-hold-refused`.
  **Monthly partitioning is live (S5a):** `V10` carved the DEFAULT partition into
  `audit_entry_YYYY_MM` children (append-only never relaxed — the carve moves rows by
  DETACH/CREATE/INSERT/TRUNCATE/ATTACH with `seq`/`chain_hash` verbatim), and
  `AuditPartitionMaintainer` create-aheads the current+next month at startup + daily. Watch for the
  **`AUDIT_DEFAULT_PARTITION_NONEMPTY`** ERROR marker — it means rows are landing in the DEFAULT
  safety net (create-ahead failing, e.g. the connection lacks owner DDL), so the future purge could
  not drop them.
  **The retention purge + legal hold are live (S5b):** the BFF `@Scheduled AuditRetentionPurger`
  drops whole aged-out months via the `SECURITY DEFINER purge_audit()` (a DB-enforced 400-day
  floor + legal-hold + whole-partition-age; the app role has `EXECUTE` only, never raw `DROP`),
  writing a chain-boundary **checkpoint** config event BEFORE each drop (fail-closed). Alerts:
  a **dead-man on the absence of a recent `audit-retention-purge` event** (the earliest signal, long
  before disk fills), and the **`AUDIT_RETENTION_PURGE_ABORTED`** ERROR marker (a purge could not be
  audited, so it did not run). Disable with `inspector.audit.retention-purge.enabled: false` — a
  STOPPED purge is then visible via that dead-man. Legal holds are set/released ADMIN-only at
  `/api/admin/legal-holds` (each a fail-closed audited event); lowering `inspector.audit.retention-days`
  below the 400-day DB floor is refused at boot.
- PII: variable payloads in audit rows are potentially personal data. Per-engine
  `audit-payload: full|redacted|metadata-only`; secret-name denylist → `«redacted»`; payload
  bodies role-gated OPERATOR+; erasure = skeleton-preserving redaction (accountability
  columns + hash chain survive, value columns blank, redaction itself audited). Optional
  registry `jurisdiction`; conflicting jurisdictions ⇒ one inspector per jurisdiction.
- Sizing worksheet maintained (rows/day × payload bytes → disk alert at 80%); Hikari pool
  explicitly sized (default 20) and alerted on exhaustion.

## 7. Threat model (R-OPS-07/08, ARCH §8)
Compromise of the BFF = admin on every registered engine. **Where the audit chain's tamper
evidence actually sits in this model:** a compromised BFF process holds only the
`inspector_app` DB role, which the append-only guard trigger + REVOKE UPDATE/DELETE
(OPERATIONS §6) already block from rewriting or deleting audit history — that threat IS
covered. The unkeyed hash chain's own honest limit is a DIFFERENT, stronger actor: one with
direct superuser write access to the audit Postgres (able to disable the guard trigger
itself), who could alter a row and recompute every hash after it undetected — HMAC keying
would close that gap (issue #311, PO-gated, not yet built). Mitigations: egress allowlist
(engines + Postgres only); actuator `env`/`configprops`/`heapdump` disabled or sanitized;
**one unique credential per engine** — never shared; secrets as 0400 mounted files where
possible (`password-file` refs re-read per attempt → rotation without restart; a 401 surfaces
as "credential rejected", distinct from unreachable); non-root, read-only-FS container, no
redirects followed on engine calls. Injection: engine/user text is data (no HTML
interpretation — ESLint-enforced), CR/LF-strip + caps on ingest, CSV formula-escape.
**Break-glass** (R-SAFE-06, built v2 — IDP-SECURITY.md §7): sealed local ADMIN account on a
distinct `/break-glass` chain+path that works **when the IdP is down** — reachable via a
directly-known URL (RUNBOOK §4), a plain JS-free HTML form the BFF itself serves. There is
deliberately no auto-surfaced "IdP-unreachable" interstitial: every non-`/api` path is
`authenticated()`, so the SPA can never load pre-auth, and a down IdP fails as the browser's own
native network error on the IdP's foreign origin — no event the BFF's own origin, or the SPA's
JS, ever observes. 4 h session,
distinguished audit flag + alert-on-login + red page banner, mandatory reason ≥10 on every verb
(per-session sticky reason for tier-0 repeats), rotate after use. ADMIN-global but **never**
`ACCESS_ADMIN`/`REGISTRY_ADMIN` — a bricked mapping is recovered via the `INSPECTOR_ACCESS_ADMIN_GROUP`
env grant or the `mapping-source: file` pin (see RUNBOOK), never break-glass. **Audit degrades,
never blocks:** if Postgres is unreachable *concurrent* with the IdP outage, break-glass audit
falls back to a **local tamper-evident append-only file sink** (write-success gates the action) —
the one deliberate fail-closed exception, reconciled to `audit_entry` on recovery.
**A user with no mapping (#758, R-SAFE-17).** On `oidc`, signing in does not imply a role: a user
whose groups map to no grant signs in, then sees only "No access granted yet — ask an Inspector
admin" (their name and Sign out stay in the header). Every data read refuses them, with `403`
`code: no-engine-role` (the three stored migration analysis/plan reads by id keep their `404` /
`rbac-denied`) — distinct from a per-engine refusal of a user who holds a role elsewhere —
so an access log full of `no-engine-role` names users waiting for a mapping, not an attack. Fix it by
mapping one of their groups to at least VIEWER on one engine (`/admin/access`, or the mounted
mapping file); it applies within the reload TTL, no re-login. `GET /api/me` and `GET /api/meta` stay readable to any signed-in principal;
`/actuator/prometheus` and `/actuator/info` need the `METRICS` grant (#772, §2).
**An admin with no engine role (#771).** A REGISTRY_ADMIN / ACCESS_ADMIN with no role on any engine
is refused the same reads (`no-engine-role` in the access log) but the SPA lands them on their
admin page with an "administrative access but no engine role" line, not on a page of refusals. If
they should see process data, map a group to at least VIEWER on an engine.
Session policy (R-SAFE-07, built v2 — IDP-SECURITY.md §5): fixation protection (scoped to
`oidc`/form so the dev Basic-per-XHR SSE isn't orphaned), idle timeout 12 h / absolute 24 h
(**warn-before-guillotine**, never a takeover over a dirty wizard draft), `HttpOnly; Secure;
SameSite=Lax`; OIDC group membership re-evaluated within a **bounded window** — the dangerous set
(tier-3 verbs + bulk + every mapping write) forces a fresh re-authentication (challenge→replay at
verb-intent, never after the confirm token is typed) and resolves grants from the re-authed
principal; bulk jobs survive session expiry, cancel requires a live session. Transport/header
posture (R-OPS-16): app-level `nosniff`/`frame-ancestors`/`Referrer-Policy`/`Permissions-Policy`
always on, **CSP now ENFORCES** (S5 — observation window over; a deploy can set
`csp-report-only:true` to re-observe, and an absent key means enforce), the demo nginx MIRRORS the app header set on the SPA
document it serves directly, **HSTS off in the app by default** (the proxy owns it — never
double-emit; the demo Traefik HSTS is a moderate 24 h, no preload), CORS off. Readiness = "mapping loaded (DB rows or file seed)" + a distinct **"mapping resolves
zero effective grants / seed failed" health indicator + alert** (READY alone can't tell seeded-fine
from seeded-to-zero).

**GitHub security features (#444), enabled on the public repository via the REST API**
(admin `repo` scope). Re-check with `GET /repos/x3kcl/process-inspector` (`security_and_analysis`)
and `GET /repos/x3kcl/process-inspector/vulnerability-alerts` (204 = on, 404 = off):

| feature | API | state |
| --- | --- | --- |
| Dependabot alerts | `PUT /repos/{owner}/{repo}/vulnerability-alerts` | enabled |
| Dependabot security updates | `PUT /repos/{owner}/{repo}/automated-security-fixes` | enabled |
| Secret scanning | `PATCH` repo `security_and_analysis.secret_scanning.status=enabled` | enabled |
| Secret scanning push protection | same PATCH, `secret_scanning_push_protection` | enabled |
| CodeQL default setup | `PATCH /repos/{owner}/{repo}/code-scanning/default-setup` with `java-kotlin` and `javascript-typescript` | configured; analysis runs on GitHub-hosted runners, not the slot pool |

CodeQL does not use the self-hosted slots. Secret-scanning non-provider patterns and validity
checks stay off (not part of #444). Alerts are triaged in the GitHub Security tab; a true
positive that security updates cannot open a PR for gets an issue, a false positive is
dismissed there with a reason. First batch (2026-10-21): Dependabot alerts empty, secret
scanning empty, one CodeQL alert (`js/incomplete-multi-character-sanitization` on
`frontend/src/surgery/activityCatalog.ts`) dismissed as a false positive — the regex strips
BPMN comments before a start-tag scan, and the BFF re-validates every id. Version-update
PRs are Dependabot's job (§8), not a hand-filed duplicate per advisory.

## 8. CI gates — the authoritative merge-blocking list (R-OPS-06)
**`main` ruleset (#449).** A repository ruleset requires the `ci.yml` check names (`lint`,
`unit`, `frontend`, `e2e`, `docker`, and each `integration` matrix leg), requires the branch
to be up to date, and blocks force-push, deletion, and a non-linear history. No approving
review is required. Repository admins may bypass the pull-request rule only (emergency path,
RUNBOOK §0). A direct `git push origin main` is rejected. `cut-release.yml` pushes a tag and
then calls `release.yml`; the ruleset targets `refs/heads/main` only, so a tag push is not
blocked. It is not re-dispatched here: a dispatch cuts a real release and publishes images.

**Merge queue (ci-lib, bodo/ci-lib#177).** `ci.yml` calls the ci-lib gate (`gate.sh ci-light|ci-heavy`; contract in
`ci/manifest.env` + `ci/contract.sh`, library pinned by `CI_LIB_TAG` in `ci.yml`, `nightly.yml` and `supply-chain.yml`, fetched from the operator's Gitea with the
`CI_LIB_TOKEN` secret, also under Dependabot secrets). The job ids are the ruleset's check names, unchanged. A pull
request runs `lint`, `unit`, `frontend`, `e2e` (ci-light); a push to `mq/**` runs those plus `docker` and the
`integration` legs (ci-heavy), and there is no push trigger for `main` (the queue fast-forwards a batch that already
passed). `merge-queue@process-inspector` runs on hp02 from a one-minute timer (GitHub cannot reach it, so no webhook),
with a fine-grained token (Contents, Pull requests, Actions and Issues: Read and write on this repository; Issues is needed to comment, #666) in
`~/.config/process-inspector/github-token`, the queue account as a bypass actor on the `main` ruleset, and the `queue`
label; the unit is installed with ci-lib's `mq/units/activate-repo.sh`. Consequence: `docker` and `integration (...)`
never report on a pull request, so GitHub's own Merge button stays blocked for non-admins: landing is the queue's job: `scripts/pr-queue.sh <PR>` labels a head whose every `pull_request` run (`ci`, `supply-chain-pr`, ...) is green, `--watch` blocks until merged. A per-head refusal (a red PR lane, `lr-1`, `lr-2`, a skipped lane) does NOT remove the label (only a red batch does, with a comment): the queue comments once per head (`mq-red:<sha>`, `mq-red-first:<sha>`, `mq-red-frozen:<sha>`, `mq-skip:<sha>`, plus a machine-readable `mq-verdict` with `state:refused`) and waits for a new head; `pr-queue.sh --watch` exits 1 on it and `--status` prints `refused: <code or marker>`.
ci-lib public mirror: decided 2026-11-17 to keep cloning from the operator's Gitea with CI_LIB_TOKEN; nothing of ci-lib is published
(ci-lib's `publish/mirror_snapshot.py` stays unused).

**Landed in `.github/workflows/ci.yml` (merge-blocking):** `lint` (Spotless/palantir) ·
`unit` (backend build + unit suite incl. the **ArchUnit anti-flakiness rule**: `Thread.sleep`
in any test class = build failure) · `frontend` (**ESLint strict-type-checked + Prettier**,
**Vitest**, watermark check, tsc, vite build) · **OpenAPI drift gate** (boots the BFF,
regenerates `schema.d.ts`, `git diff --exit-code`) · `docker` (multi-stage image build) ·
`integration` matrix over **flowable-6 / flowable-7 / legacy / flap /
migration-findings** (compose up → `docker/smoke-test.sh` bounded readiness gate incl.
postgres `pg_isready` → `docker/seed.sh` → failsafe per-profile IT). The
`migration-findings` leg boots flowable-6 + flowable-7 together so
`MigrationFindingsIT` can calibrate typed-findings severity on both majors in one
suite (#362 — the `SCOPE_COLLAPSE_TOKEN_LOSS` tier-3 blocker must not be able to
regress silently).
**Landed in `.github/workflows/nightly.yml` (NOT merge-blocking — 02:17 UTC + `workflow_dispatch`;
a companion `nightly-watchdog.yml` at 08:41 UTC re-dispatches and opens a `ci`/`P4` alert issue if
GitHub's scheduler silently drops the cron — issue #290; a red run opens one `Nightly is red` issue
naming the failed jobs, and while it is open the watchdog comments once whenever the set of failing
jobs changes, not per night — #847):**
a **Testcontainers Postgres/Keycloak suite** (`container-its` job, 19 self-provisioning ITs —
audit partition/retention/roles + fail-closed, shared/team-view governance, mapping/registry
store CRUD, the ledger native queries and the two audit-repository scope predicates
(`LedgerNativeQueriesIT`, `AuditEntryRepositoryScopeIT`, `AuditEntryRepositoryAttributionIT`),
and **a real Keycloak `oidc` leg** — `OidcKeycloakIT`, sealed-login + `max_age`/
`auth_time` semantics a lightweight stub can't exercise), an **`engine-its` job** (15 ITs — the mutating corrective-action/flow-surgery/migration/bulk
set plus `SelfHealDwellSuppressionIT`, `SelfHealLikelyLaneIT` and `SelfHealMixedLaneIT` —
which the PR gate skips for the zero-flake doctrine), a **`perf-p1` job** (k6
against the seeded FIX-REF-01 reference dataset, asserting the SPEC §2 R-NFR-01/02 latency
budgets), and an **`e2e-real` job** (#466: Playwright → Vite → BFF jar → flowable-6 engines,
no `page.route`, `frontend/e2e-real/`; a red run uploads `playwright-report-real` with traces
and the BFF log — TEST-STRATEGY §12). A red nightly is a morning-routine triage, not a push gate.
Every job runs its commands through the ci-lib gate,
`gate.sh ci-nightly` with `CI_PART=<job id>`; they live in `ci/contract.sh`, so a nightly job
reproduces by hand as `CI_PART=engine-its bash ci/contract.sh ci-nightly` (#641).

**Supply-chain scan: `.github/workflows/supply-chain.yml` (own schedule, 03:47 UTC +
`workflow_dispatch`, NOT merge-blocking — #847).** It was a nightly job until #847; an upstream CVE
then made the whole test nightly red and hid real test failures. Now a red scan is red for this
workflow only, and the nightly watchdog does not see it. The `supply-chain` job: Trivy image scans of **both** shipping images —
BFF and web — plus fs-scans of `backend/pom.xml` and `frontend/package-lock.json`,
HIGH/CRITICAL fixed-in-upstream hard-fails; a CycloneDX SBOM artifact per image; the frontend
npm-audit gate below. The steps live in `.github/actions/supply-chain` so the job name stays
`supply-chain`. A red run upserts one open issue titled `[supply-chain] Nightly advisory triage`
(body marker `supply-chain-triage`, label `supply-chain`); a later green run closes that issue
and no other `supply-chain` issue (#447). `workflow_dispatch` input `triage-drill=red|green`
on `supply-chain.yml` exercises the upsert without building images (its commands are the
`supply-chain-triage-drill` part of `ci-nightly` in `ci/contract.sh`).

**Frontend npm-audit gate — dated-exception allowlist (issue #297).** A bare
`npm audit --audit-level=high` goes permanently red the instant any high+ advisory has no
in-range fix, training the team to ignore the job — worse than no gate. The `supply-chain`
job instead runs `scripts/check-npm-audit-allowlist.mjs` (Node, runnable locally the same
way): it diffs `npm audit --json` against the checked-in `frontend/npm-audit-allowlist.json`
and fails on either (a) a high/critical advisory with no matching entry, or (b) any allowlist
entry whose own `expires` date has passed — even if the advisory is still unfixed, so an
exception can never rot silently; someone must re-check for a fresh in-range fix and either
renew (new date + justification) or escalate. A patchable advisory is never allowlisted — it's
just fixed (`npm audit fix`) and drops out of the audit entirely; the allowlist is only for
advisories confirmed to have no safe in-range fix at review time. **Cadence:** review the
allowlist whenever the gate goes red on an expiry, and at minimum each monthly adversarial
review sweep (`deferred-work-tracking` cadence) — re-run `npm view <pkg> versions` for every
open entry before renewing, since "no fix available" is frequently wrong on a second look
(the `npm-audit-redocly-overrides` lesson).

**Trivy fs-scan gate on the lockfile — same dated-exception doctrine, second mechanism.**
The npm-audit gate above only made `npm audit` allowlist-aware; the `supply-chain` job's
Trivy fs scan of `frontend/package-lock.json` is an INDEPENDENT gate over the same lockfile
and kept hard-failing on the identical advisory (react-router's RSC-only CVE,
`GHSA-qwww-vcr4-c8h2`) after #297 landed. `frontend/.trivyignore.yaml`, wired into that one
step via the `trivyignores` action input (`TRIVY_IGNOREFILE` under the hood — never the
image-scan step or the backend `pom.xml` fs-scan step), carries the matching exception using
Trivy's own YAML ignore-file mechanism: a per-finding `expired_at` (the plain-text
`.trivyignore` format has no room for a real justification and only supports a bare
`exp:YYYY-MM-DD` suffix). Once `expired_at` passes, Trivy prunes the entry before matching —
the finding reports as active again and the gate goes red, mirroring the npm allowlist's own
expiry behavior exactly. **Drift rule:** every GHSA id/date pair in `frontend/.trivyignore.yaml`
must match its counterpart in `frontend/npm-audit-allowlist.json` exactly — the two dated
exceptions cover the same lockfile advisories via two different tools, and
`scripts/check-npm-audit-allowlist.mjs` cross-checks both files and fails the run on drift.
Renew both together.

**Current exceptions (2026-11-12, #442).** `backend/.trivyignore.yaml`: none. `backend/pom.xml`:
no CVE version pins — Boot 4.2.1 manages the fixed Tomcat/Jackson/Framework lines. Frontend:
`npm-audit-allowlist.json` and `frontend/.trivyignore.yaml` empty; no `package.json` `overrides`
(#442: every parent now resolves the patched version on its own).

**Trivy IMAGE scan — the `apk upgrade` cache trap (nightly #66/#67).** The BFF runtime image
runs `apk upgrade --no-cache` so patched Alpine packages land ahead of eclipse-temurin's own
next `25-jre-alpine` re-cut. That step's buildkit cache key is the literal command string,
which never changes — so with a warm `cache-from: type=gha` the layer is replayed verbatim and
the "fresh" image silently carries whatever package set was current when the layer was first
built. Nightly runs 66 and 67 went red on `CVE-2026-14456` (`openssl`/`libcrypto3`/`libssl3`
3.5.7-r0, fixed in 3.5.8-r0, already published in the Alpine repo) with **every** build layer
logging `CACHED`: the scanned image was a byte-identical replay of the run-65 build, so no
number of re-runs could ever have gone green. The runtime stage is therefore **named**
(`FROM eclipse-temurin:25-jre-alpine AS runtime`) and every workflow that builds a BFF image
for scanning or for publication passes `no-cache-filters: runtime` to
`docker/build-push-action` — `.github/actions/supply-chain` (called by `supply-chain.yml` and
`supply-chain-pr.yml`), `publish-edge.yml` and `release.yml` alike. Scoping it to the runtime stage keeps the expensive maven `build` stage
cached, so the cost is seconds. **Applying it to the publish workflows is not optional:** if
only the scan build were uncached, the gate would certify one artifact while users pulled a
different, staler one. `ci.yml`'s docker job deliberately keeps a fully warm cache — it only
proves the Dockerfile still builds, and is not a supply-chain gate.

**Genuinely still to land:** Playwright smoke + axe (no CI wiring exists at all yet, tracked
issue #85, blocked on #88's remaining U5 frontend-fitness prerequisite — U1/U2 landed) · a
dedicated static WireMock fixture suite for 6.x/7.x error-JSON shape (partially covered
differently today: WireMock proves pure HTTP-client behavior in `GuardedCallerTest`, and the
live `integration` matrix's flowable-6/7/legacy profiles exercise real error-JSON shape
end-to-end — but no standalone fixture suite pins it).
**Where CI runs:** dockerized self-hosted **runner slots** (`docker/ci-runner/`, image =
`myoung34/github-runner` + Maven/python3/jq; zero paid Actions minutes). Harness ports are
fixed remaps, so parallelism is **port-namespace slots**: each runner container carries a
disjoint pre-computed port block as env (engines/PG/BFF per slot; `ci.yml` honors it with
slot-1 fallback, and the frontend job's throwaway Postgres uses a Docker-assigned random
host port). Jobs serialize within a slot, so cross-PR runs AND same-run matrix legs
parallelize across slots collision-free. `scripts/ci-runner.sh ensure` (before every
push/PR — green-ci skill step 0) starts the slots and fails if any FOREIGN (slot-less)
runner is online. Ephemeral (one job per container, fresh registration each restart),
`network_mode: host` (jobs address published ports via localhost), host `docker.sock`
(integration legs drive the shared daemon; trusted-operator model — no fork PRs),
`restart: unless-stopped` for reboot survival. Registration: repo-scoped PAT via
`GITHUB_PERSONAL_ACCESS_TOKEN` env ref, exchanged at start for short-lived tokens.

**CI dashboard — one glanceable view of the estate (hp02 `:8091`).** `scripts/ci-status.sh`
renders the whole Actions estate as one snapshot: the runner-slot fleet grouped by box,
`main`'s own verdict, every workflow's newest run, the latest nightly **broken out per job
with its failing STEP**, and each open PR's gate. Run it as text anywhere
(`bash scripts/ci-status.sh`) or as JSON (`--json`).

`scripts/ci-dashboard-push.sh` feeds the web version, a sibling of flap's board on the same
box and deliberately the same shape so the two read alike:

| piece | where | why there |
| --- | --- | --- |
| probe + render | **hp04** (per-minute cron) | the only box holding `GITHUB_PERSONAL_ACCESS_TOKEN` |
| static page + `status.json` | **hp02**, `~/pi-ci-dashboard`, container `pi-ci-dashboard` | the always-on box the operator's browser points at |

Only **rendered JSON** crosses the hop — the PAT never leaves hp04 and the dashboard host
never needs, sees or stores a credential (env-ref iron rule). Set-up is
`bash scripts/ci-dashboard-push.sh --deploy` then `--install-cron`; the page computes ages
client-side from absolute epochs, so a dead pusher renders as an explicit **STALE** pill
rather than a frozen "live" view.

**Where the cron lives matters.** The crontab line bakes in `$PWD`, so that checkout *is*
what the board executes every minute. `--install-cron` refuses to run from
`.claude/worktrees/` — those are per-task agent scratch worktrees, and a cron pinned into
one keeps working right up until the directory is cleaned up, then freezes the board (
honestly, as STALE — but uselessly). Same ephemeral-directory shape that froze the demo
bind-mounts in #396. A worktree as such is fine: this probe runs from the permanent
`~/workspace/pi-wt-ci-dash` (sibling convention to `~/workspace/pi-wt-selfheal`, the
sanctioned demo-deploy checkout), because the primary checkout cannot hold `main` while
another worktree does. **After changing anything under `scripts/` or `deploy/ci-dashboard/`,
refresh that checkout** (`git -C ~/workspace/pi-wt-ci-dash pull --ff-only`) and re-run
`--deploy` — otherwise the board keeps running the old code.

**The cron needs the PAT, and cron has no rc.** `~/.bashrc` early-returns for
non-interactive shells, so a cron-launched refresh sees no
`GITHUB_PERSONAL_ACCESS_TOKEN`, `ci-status.sh` bails, and the board ages into STALE and
never returns — the first cron installed here did exactly that. `ci-dashboard-push.sh`
therefore lifts *only* that one `export` line out of `~/.bashrc` when the variable is
absent: not a second copy of the secret (env-ref iron rule — one source of truth), not a
full `source` of the rc. `--install-cron` then **proves it works under `env -i` before
installing**, and refuses (exit 7) if it can't — installing a job that silently no-ops is
worse than installing nothing. The probe runs `--selftest` (render-only: no lock, no rsync),
i.e. the *same entry point cron invokes*, because the token resolution lives in
`ci-dashboard-push.sh` — an earlier version probed `ci-status.sh` directly and refused a
setup that would have worked. The cron's last cycle is at
`/tmp/pi-ci-dashboard-push.log` (overwritten each run, so it never grows); read that first
when the board goes stale, since `>/dev/null` is what made the original breakage invisible.

**Build in the merge gate, scan on a schedule and on dependency PRs — for BOTH images (issues #409, #412, #446).**
`ci.yml`'s `docker` job builds the BFF **and** the web image (`context: frontend`); it still
does not scan them. A vulnerability scan on *every* PR goes red the moment upstream publishes
a CVE overnight, reddening work that did not touch a dependency. So ordinary PRs answer
*does it still build?* and the scheduled `supply-chain.yml` answers *is it still clean?*. The exception is
`.github/workflows/supply-chain-pr.yml`: a pull request whose paths include `backend/pom.xml`,
`frontend/package.json` / `package-lock.json`, either Dockerfile, `docker/ci-runner/**`, a
Trivy ignore, or `frontend/npm-audit-allowlist.json` runs the same `.github/actions/supply-chain`
composite as the scheduled scan. It does not file the advisory issue (`supply-chain.yml` owns that). Image
tags include the Actions run id because every slot shares the host Docker daemon. Until #412
the web image had neither a build nor a scan — a PR could break `frontend/Dockerfile` and
merge green.

**Dependabot (#445).** `.github/dependabot.yml` opens weekly PRs (Monday 06:17 UTC, off the
hour): maven `/backend`, npm `/frontend`, github-actions `/`, docker `/`, `/frontend`, and
`/docker/ci-runner`. Minor and patch updates are grouped into one PR per ecosystem; majors
are separate. Majors that already have a migration issue are ignored (Boot 4 parent #440,
AG Grid #456, the Vite/Vitest toolchain #457, TypeScript #458, bpmn-js and cmmn-js). Those
PRs carry the `supply-chain` label and match the path filter above, so they run both `ci.yml`
and the scans. Dependabot's own updater cannot use self-hosted runners on a public
repository (GitHub-hosted, not billed). The workflows it triggers do use the slot runners,
with a read-only `GITHUB_TOKEN` and no Actions secrets — `ci.yml` no-ops the `flap`
leg's harness steps for `dependabot[bot]` (job-level `if` cannot see `matrix`) because
that leg pulls a private ghcr image. Docker Hub login
stays `continue-on-error` when the secret is absent.

**Both shipping images are gated, not just the BFF (issue #409).** The web image
(`frontend/Dockerfile` → `…-web`) was scanned by nothing until #409 and had no `apk upgrade`
at all, so it published **35 fixable HIGH/CRITICAL findings (2 CRITICAL)** to ghcr.io, Docker
Hub and the public demo — every one already patched upstream, including openssl `3.3.3-r0`
against a published `3.3.7-r0`. The BFF image would have hard-failed on any single one of
them; the web image shipped all 35 because nothing looked at it. It now carries the same
`apk upgrade --no-cache`, the same named `runtime` stage + `no-cache-filters` pairing, the
same scan flags and its own SBOM. **Rule: a shipping image without a scan is worse than an
unscanned one — it reads as covered.** Any new published image gets all four (upgrade, named
stage, scan, SBOM) in the same change that introduces it.

Upgrading Alpine packages under a pinned base tag is safe *here* specifically because the
nginx image takes nginx from the **alpine** repo (no upstream `nginx.org` repo in
`/etc/apk/repositories`) and its packaged revision is already the newest there — the upgrade
moves libraries, never nginx. **Re-verify that on any base-tag change**; it is the assumption
the whole line rests on.

**Base tag currency is a separate axis from `apk upgrade`, and neither substitutes for the
other.** #409 fixed the web image under `nginx:1.27-alpine`, which tracked alpine **3.21**
while the BFF was already on **3.24** — `apk upgrade` was doing a lot of work to compensate
for an aging tag. Moving to `nginx:1.30-alpine` (nginx **1.30.4**, the stable branch; alpine
**3.24.1**, now matching the BFF) collapses that gap, measured at the bump:

| | fixable HIGH/CRITICAL in the base |
| --- | --- |
| `nginx:1.27-alpine` (alpine 3.21.3) | **35** |
| `nginx:1.30-alpine` (alpine 3.24.1) | **2** |
| …after `apk upgrade` | **0** |

The residual 2 on the *fresh* tag are `CVE-2026-14456` — the very finding that reddened
nightly #66/#67 on the BFF image. That is the standing lesson: **a current base tag narrows
the window, it never closes it**, so both mechanisms stay.

**Drift has its own alarm now (issue #413), because a green scan cannot raise one.** Both
Trivy image steps scan *after* `apk upgrade`, so a base that has aged but is still patchable
scans **green** — the drift is invisible exactly because the compensating mechanism is
working, and only becomes visible once a CVE lands that `apk upgrade` can no longer reach,
i.e. after it is already a problem. A green scan is evidence of a patched image, never of a
current base. `scripts/check-base-image-currency.sh` (scheduled `supply-chain`, runnable
locally) measures what the scan structurally cannot:

1. **drift** — every `FROM … AS runtime` base against current Alpine stable, failing past
   `MAX_DRIFT` minors (default 1, deliberate slack: upstream tags legitimately lag a release
   by weeks, and failing on that would train people to ignore the check);
2. **skew** — our own shipping images against each other. They should share an Alpine minor;
   the moment they diverge, one is aging, and that is the earliest honest signal available.

Bases are **discovered, not listed** — a `FROM … AS runtime` stage is by construction the one
that ships (that naming is already load-bearing for the `no-cache-filters` pairing), so a new
shipping image is covered the day it is added, not the day someone remembers this file.
Verified against the real regression: replayed with `nginx:1.27-alpine`, both the drift check
(3 minors) and the skew check fire independently and the run exits 1.

**`lane` — the cross-wall contract (`ci-lane/1`).** The mikrotik-dashboard CI hub
aggregates this wall and flap's into one board. It used to re-derive lane state from this
payload's internals and key its work items on *label text*, so every reword of
`main.gate.label` minted a fresh duplicate P1 issue. `status.json` therefore carries an
additive top-level `lane` block; everything else in the payload is unchanged, and a consumer
may keep its own normaliser as a fallback.

Three rules carry the whole value:

1. **`code` is a stable slug; `text` is disposable prose.** Consumers key work items on
   `(id, code)` and never on `text`. Codes here are **append-only** — an existing slug never
   changes meaning or disappears without warning the consumer first. This is the rule that
   kills the duplicate-issue class.
2. **`owner` says who acts.** This wall only ever emits `self`: everything it can observe is
   this repo's own CI, which this repo's owner fixes. A consumer should display these and
   never file work on our behalf.
3. **`state` is authoritative here**, so consumers stop inferring lane colour from our
   internals and our field layout stops being their breaking change. It is the merge-gate
   verdict **escalated by any `critical` attention row** — with every runner slot offline the
   gate is still green on the last SHA, so a gate-only mapping would paint this lane `ok`
   while the project cannot run CI at all, which is the "board reads healthy when it is not"
   failure the whole contract exists to prevent. Only `critical` escalates, so a red nightly
   (`warning`) still leaves a mergeable `main` reading `ok`.

Codes: `gate-red` (critical — `ci.yml` red on `main` HEAD), `nightly-red` (**warning**, not
critical — the nightly is explicitly not merge-blocking, and paging on it is how a gate gets
tuned out), `runners-down` (critical — zero online slots means every run queues forever),
`pr-gate-red` (warning).

**What this wall deliberately does NOT emit: `stale` and `wall-down`.** A generator cannot
report its own death — if the pusher stops, `status.json` is simply never rewritten and
whatever state it last held freezes in place, so a `stale` flag would be absent in exactly
the case it exists for. Staleness is the consumer's call from `generatedEpoch`, which is the
same reason the page computes ages client-side rather than baking in an age. `error` *is*
ours: it means the generator ran but its probes failed, which is a genuinely different fact
from a dead generator and one a consumer cannot otherwise distinguish.

**Two verdicts for `main`, never conflated** — the board splits *merge gate* (`ci.yml` on
that SHA: the `green-ci` definition of done) from *all workflows* (which folds in the
explicitly non-merge-blocking nightly). Rolling them together would paint a perfectly
mergeable `main` red every morning a nightly goes amber, which is exactly how a gate gets
trained out of an operator's attention.

Isolation on the shared box: its own compose project (deliberately **not** named
`pi-ci-s<N>-*`, so no harness job's scoped `down -v --remove-orphans` can reach it), a
bind-mounted site dir rather than a named volume, and `restart: unless-stopped`. It binds
`0.0.0.0` on purpose — the box is WireGuard-only and the content is CI telemetry.

### hp04: orphaned MCP containers (#616)
`.mcp.json` starts `github-mcp-server`, `playwright/mcp` and `postgres-mcp` as `docker run -i --rm`
children of a Claude session. A session that dies without closing stdin leaves the container
running (a Chromium per Playwright container, open connections per postgres-mcp). Reap them with
`scripts/mcp-reap.sh` (operator, on the host):

```bash
scripts/mcp-reap.sh           # dry run: CONTAINER IMAGE AGE VERDICT, changes nothing
scripts/mcp-reap.sh --apply   # docker stop the ORPHAN rows only
```

A container is `live` only when a running `docker run` client for the same image started within
`MCP_REAP_WINDOW` seconds (default 10) of the container's creation; each client matches one
container. Anything else is `ORPHAN`. The script only ever looks at those three images, so the
demo, cryt, nextcloud and immich containers are never listed or stopped. Caveat: a session whose
MCP server failed to connect (for example the postgres-mcp connect timeout) has no client any
more and its fresh container reads as ORPHAN, which is correct; but do not `--apply` while you
are starting sessions, a container still being created can read as an orphan for a second.

### Pilot data pull (#479, #480)
One read-only pull of what the playbook-demand re-check (#479, feeds #106) and the
attention-default memo (#480) need from the demo store. Operator, on hp04:

```bash
scripts/pilot-data-pull.sh ./pilot-data-$(date -u +%F)
```

It runs `psql` through `docker exec -i process-inspector-demo-postgres-1` with the container's own
`POSTGRES_*` environment (nothing on the host command line), every query inside
`BEGIN READ ONLY` with `ON_ERROR_STOP` and a 300 s statement timeout. `PILOT_PG_CONTAINER`
(and `PILOT_PG_USER`/`PILOT_PG_DB`) override the target, for example to rehearse against the dev
Postgres `process-inspector-postgres-1`. Output: `00-run-meta.txt`, `01-table-spans.csv`
(rows and min/max timestamp per table, so the usable span is visible), `playbook/` (the committed
`mine-playbook-demand.sql` as is, the same with the `DEMO-SEED-WINDOW.md` window and any instance
touched inside it excluded, an action histogram, the seed-window rows) and `ledger/` (G5 trusted
current-era span, G1/G2/G4 inputs, RETRYING spells, triage_snapshot spans, raw `incident`,
`incident_episode`, `incident_occurrence`, `bulk_job`). Exit 1 lists any query that failed.

What to do with the folder: do not commit it (it is demo operational data). Hand it over, then the
review files are written from it: `docs/reviews/S0-PLAYBOOK-DEMAND-2026-11.md` from `playbook/`
(verdict from `11-demand-excl-seed.csv`; `10-` is the unfiltered comparison) and
`docs/reviews/ATTENTION-DEFAULT-2026-11.md` from `ledger/` (G5 in `21-`, replay the raw
occurrence rows through `scripts/attention-harm-search.py` / the neutrality test).

## 9. Compose profiles
Dev engine profiles in `docker/docker-compose.dev.yml`: **`flowable-6`** (6.8.0 pair,
default via `docker/.env` `COMPOSE_PROFILES`) / **`flowable-7`** (7.1.0, :8083) /
**`legacy`** (6.3.1 pre-cliff, :8084) / **`postgres`** (:5433).
Production is its own file, `docker/docker-compose.prod.yml` (walk-through:
[INSTALL.md](INSTALL.md)): release images, the `oidc` profile, Postgres with the role split of
`deploy/sql/audit-roles.sql` (the BFF connects as `inspector_app`, Flyway migrates as the owner),
and a Caddy proxy with TLS, forwarded headers on and SSE buffering off. Its `keycloak` profile adds
an example identity provider. `scripts/prod-compose-selftest.sh` and
`scripts/prod-keycloak-selftest.sh` (lint part) pin that wiring.
Secrets per target: compose `.env` mode 600 gitignored; k8s `Secret` via `envFrom`.
Every published port of the dev, flapdemo, release and prod compose files binds
`${PI_BIND_ADDRESS:-127.0.0.1}` (LAN access is the opt-in `PI_BIND_ADDRESS=0.0.0.0`); the default
credentials in the dev compose are acceptable only because of that. `scripts/check-compose-bind.sh`
(lint part) fails on a port published without a loopback bind address.
Container sizing: requests 0.5 CPU/1Gi, limits 2 CPU/2Gi (revisit at M6 load test),
`-XX:MaxRAMPercentage=75`, OOM heap dump to a mounted volume.

## 10. Runbook index (docs/RUNBOOK.md — release-gate deliverable, R-GOV-02)
Restart procedure incl. INTERRUPTED-job recovery · deploy checklist (drain → window →
verify) · restore drill script · "inspector down / inspector suspect": where to curl from
(only hosts inside the ARCH §6 fence), break-glass credential procedure, the REST Parity
Appendix (R-L3-02), and the warning that direct engine mutations bypass the audit golden
master and must be hand-logged in the ticket.
