# Process Inspector — demo seed

A one-shot helper image for the Flowable **Process Inspector** quick start. It waits for the
Flowable engines it is pointed at, deploys the demo processes and starts one instance per status
arc (completed, failed, retrying, suspended, active, timer, sub-process), then exits.

It talks to the engines over the Flowable REST API only and is meant for throw-away demo
engines. Do not point it at an engine you care about: every run adds instances.

Pairs with [`x3kcl/process-inspector-bff`](https://hub.docker.com/r/x3kcl/process-inspector-bff)
and [`x3kcl/process-inspector-web`](https://hub.docker.com/r/x3kcl/process-inspector-web).
Source & full docs: **https://github.com/x3kcl/process-inspector**

## Run it

Use the published quick-start compose with the `demo` profile. It starts the inspector, two
Flowable 6.8 engines and this seed:

```bash
curl -LO https://github.com/x3kcl/process-inspector/releases/latest/download/docker-compose.release.yml
INSPECTOR_DEV_PASSWORD=pick-one docker compose -f docker-compose.release.yml --profile demo up -d
# UI on http://localhost:8080
```

## Configuration

| Variable | Meaning | Default |
|----------|---------|---------|
| `SEED_ENGINES` | Whitespace-separated list of `<base-url>[|<user:password>]`, e.g. `http://engine-a:8080/flowable-rest/service|rest-admin:test` | none (required) |
| `SEED_CRED` | Credentials for an entry that names none | `rest-admin:test` |
| `SEED_WAIT_TRIES` | Polls of `<base-url>/management/engine` per engine before the container exits 1 | `100` |
| `SEED_WAIT_INTERVAL` | Seconds between two polls | `3` |

## Tags

Same tags as the other two images: `latest`, `<version>`, `<major>.<minor>` for releases, and
`edge` / `sha-<short>` for every green build of `main`.
