# Production install

One documented path from nothing to a Process Inspector that users reach over TLS and sign in to
through your OIDC identity provider. It uses `docker/docker-compose.prod.yml` and the released
images. For a five-minute look with demo data, use the quick start in the README instead.

What the stack is:

| Service | What it does |
| --- | --- |
| `proxy` | Caddy. Ends TLS, the only service with host ports. Sends `/api`, the sign-in paths and `/break-glass` to the backend, unbuffered (server-sent events), everything else to the frontend. |
| `backend` | The BFF on the `oidc` profile. No dev sign-in, no demo data, no built-in engine. |
| `frontend` | The web UI (nginx). |
| `postgres` | The Inspector's own store: audit log, bulk jobs, notes, registry. |
| `db-roles`, `db-grants` | Two one-shot steps that run `deploy/sql/audit-roles.sql`, so the backend connects as a role that cannot delete or rewrite audit rows. |
| `keycloak` | Optional example identity provider, only with `--profile keycloak`. |

The Inspector talks to your Flowable engines over their REST API. It ships no engine; you
register yours after the first sign-in (step 6).

## 1. Prerequisites

- A Linux host with Docker Engine and the Compose plugin, **Compose 2.24 or newer**
  (`docker compose version`).
- A DNS name for the Inspector that resolves to this host, for example `inspector.example.com`.
- A certificate for that name. Three ways, set with `PI_TLS` (step 3):
  - Let's Encrypt, automatic: the name is public and ports 80 and 443 of this host are reachable
    from the internet.
  - Your own certificate and key as PEM files.
  - The proxy's own CA, for a trial run only (browsers warn).
- An OIDC identity provider that can put the user's groups into the ID token as a JSON array of
  names. If you have none, the stack brings an example Keycloak (step 4b).
- Network access from this host to your Flowable engines' REST API.

## 2. Get the files

You need three paths of the repository, in the same layout: `docker/docker-compose.prod.yml`,
`docker/prod/` and `deploy/sql/audit-roles.sql`. Take them from the release you install. They
exist from the release after v0.12.0 on.

**Download the bundle.** Every release carries them as one asset, `process-inspector-prod.tar.gz`:

```bash
curl -fsSLO https://github.com/x3kcl/process-inspector/releases/download/<release tag>/process-inspector-prod.tar.gz
tar -xzf process-inspector-prod.tar.gz
cd process-inspector-prod
```

**Or clone only these paths**, if you prefer git or the release has no bundle yet:

```bash
git clone --depth 1 --branch <release tag> --filter=blob:none --sparse \
  https://github.com/x3kcl/process-inspector.git
cd process-inspector
git sparse-checkout set --no-cone /docker/docker-compose.prod.yml /docker/prod /deploy/sql
```

All commands below run from this directory.

## 3. The env file

```bash
cp docker/prod/env.example docker/prod/.env
chmod 600 docker/prod/.env
```

Fill in `docker/prod/.env`. The file is git-ignored. Required values:

| Variable | Value |
| --- | --- |
| `PI_VERSION` | The release, without the leading `v`: release `v1.2.3` is `1.2.3`. There is no `latest` default. |
| `PI_HOSTNAME` | The DNS name users open. |
| `POSTGRES_PASSWORD` | Password of the owner role `inspector`. Generate one, for example `openssl rand -hex 24`. |
| `INSPECTOR_APP_PASSWORD` | Password of the runtime role `inspector_app`. Generate a different one. |
| `INSPECTOR_OIDC_ISSUER_URI` | The issuer of your identity provider (step 4). |
| `INSPECTOR_OIDC_CLIENT_ID` | The client registered for the Inspector. |
| `INSPECTOR_OIDC_CLIENT_SECRET` | Its secret. |
| `INSPECTOR_ACCESS_ADMIN_GROUP` | The group whose members administer access. The backend refuses to start without it. |

Usually also:

| Variable | Value |
| --- | --- |
| `PI_BIND_ADDRESS` | `0.0.0.0` so the proxy listens on all interfaces. The default is `127.0.0.1`: the stack is reachable from this host only until you set it. |
| `PI_TLS` | Empty for Let's Encrypt. For your own files: copy them to `docker/prod/tls/` and set `PI_TLS=/etc/caddy/tls/fullchain.pem /etc/caddy/tls/privkey.pem` (the directory is mounted at `/etc/caddy/tls`; use your file names). `internal` for the proxy's own CA. |
| `PI_TLS_DIR` | Another host directory for the certificate files, instead of `docker/prod/tls`. |
| `PI_HTTPS_PORT`, `PI_HTTP_PORT` | Host ports, default 443 and 80. With another HTTPS port, every URL below carries it, the issuer included (`https://inspector.example.com:8443/...`). |
| `PI_TLS_CA` | A CA certificate (PEM file on this host) the backend must trust to reach the identity provider. Needed when the issuer's certificate comes from a private CA. |
| `INSPECTOR_REGISTRY_ADMIN_GROUP` | The group whose members register engines. Default `registry-admin`. |
| `INSPECTOR_BREAK_GLASS_PASSWORD` | Password of the sealed local admin account for an identity-provider outage. Empty: the account is off. See RUNBOOK §4. |
| `INSPECTOR_ALERT_WEBHOOK_URL` | Receives security alerts (access changes, break-glass sign-ins). Empty: they go to the log only. |
| `INSPECTOR_OIDC_GROUPS_CLAIM`, `INSPECTOR_OIDC_GROUPS_SCOPE` | The claim that lists the groups and the scope that asks for it. Both default to `groups`. |
| `PI_REGISTRY` | `ghcr.io/x3kcl` to pull from GitHub's registry instead of Docker Hub. |

The full list of `inspector.*` keys the backend binds, with type and default, is in
[CONFIGURATION.md](CONFIGURATION.md).

## 4. Sign-in

### 4a. Your own identity provider

Register a client for the Inspector:

- Confidential client, authorization-code flow.
- Redirect URI, exact: `https://<PI_HOSTNAME>/login/oauth2/code/oidc`.
- Scopes `openid`, `profile` and the one that carries the groups.
- The ID token carries the user's groups as a JSON array of names, in the claim named by
  `INSPECTOR_OIDC_GROUPS_CLAIM`.

Set `INSPECTOR_OIDC_ISSUER_URI` to the issuer of **one** tenant or realm, never a multi-tenant
endpoint. The browser and the backend container must reach it under the same URL. Details and
the reasons: [IDP-SECURITY.md §4](IDP-SECURITY.md).

Only the Keycloak example below was run end to end for this page.

### 4b. The Keycloak example

Add `--profile keycloak` to every `docker compose` command of this page. Keycloak then runs
behind the same proxy under `/auth`, with the realm `inspector` and the client `inspector-bff`
imported from `docker/prod/keycloak-realm.json`. Set in `docker/prod/.env`:

```
INSPECTOR_OIDC_ISSUER_URI=https://<PI_HOSTNAME>/auth/realms/inspector
INSPECTOR_OIDC_CLIENT_ID=inspector-bff
INSPECTOR_OIDC_CLIENT_SECRET=<generate one>
INSPECTOR_ACCESS_ADMIN_GROUP=inspector-access-admins
KEYCLOAK_ADMIN_PASSWORD=<generate one>
```

Keycloak reads `INSPECTOR_OIDC_CLIENT_SECRET` when it imports the realm on its first start, so
choose it before that. `KEYCLOAK_ADMIN_PASSWORD` has no default; Keycloak does not start without
it. `KEYCLOAK_ADMIN_USER` defaults to `admin`.

If the proxy's certificate is not from a public CA (your own CA, or `PI_TLS=internal`), the
backend cannot verify the issuer until you set `PI_TLS_CA` to the CA certificate file.

The realm has no users. After the first start (step 5), open
`https://<PI_HOSTNAME>/auth/admin`, sign in as the Keycloak admin, switch to the realm
`inspector`, create users and put them into groups:

| Group | Gives |
| --- | --- |
| `inspector-viewers`, `inspector-responders`, `inspector-operators`, `inspector-admins` | The role VIEWER, RESPONDER, OPERATOR or ADMIN on every engine (`docker/prod/scope-mapping.yml`). |
| `registry-admin` | Registering engines. |
| `inspector-access-admins` | Administering access. |

This Keycloak keeps its data in a file database in a Docker volume. It is there to try the stack
and to show the wiring, not to be your identity provider.

### 4c. Groups and roles

`docker/prod/scope-mapping.yml` says which group holds which role on which engine and tenant.
It ships with the four groups of the Keycloak example; replace the names with your groups. The
backend re-reads it within a minute. If your editor replaces the file instead of writing into
it, restart the backend so the container sees the new file:
`docker compose -f docker/docker-compose.prod.yml --env-file docker/prod/.env restart backend`.

In this setup the file is the authority; the mapping editor in the UI is off.

A role counts per registered engine. Before the first engine is registered, a signed-in user
sees the "no access" page, and a member of the registry-admin group sees the engine
administration only.

## 5. First start

```bash
docker compose -f docker/docker-compose.prod.yml --env-file docker/prod/.env up -d
```

This returns after one to three minutes. In order: Postgres starts; `db-roles` creates the
runtime role; the backend starts, Flyway migrates the schema as the owner; once the backend is
healthy, `db-grants` applies the grants. Check:

```bash
docker compose -f docker/docker-compose.prod.yml --env-file docker/prod/.env ps -a
```

`backend` is `healthy`, `db-roles` and `db-grants` are `Exited (0)`, the others are `Up`. If the
command stops on a `required variable ... is missing a value` line, that variable is empty in
`docker/prod/.env`. If the backend does not become healthy, read
`docker compose ... logs backend`: an unreachable or mistyped issuer and a missing access-admin
group both stop it at start, with the reason in the last lines.

Open `https://<PI_HOSTNAME>/`. You are sent to the identity provider and come back signed in.

## 6. Register engines

The backend only calls hosts you allow, and it reads engine credentials from its environment,
never from the database. Both go into `docker/prod/backend.env` (git-ignored, `chmod 600`):

```
# one line per allowed engine host: a host name or a CIDR
INSPECTOR_REGISTRY_EGRESS_ALLOWLIST_0=flowable.example.com
# the secret of each engine, under a name you choose
ORDERS_ENGINE_PASSWORD=<the engine's REST password>
```

Apply it with the `up -d` command of step 5; the backend restarts. Then sign in as a member of
the registry-admin group, open **Engines** (`/admin/engines`), add the engine with its REST base
URL (for example `https://flowable.example.com/flowable-rest/service`) and the **name** of the
secret variable, probe it, enable it.

Rules the form enforces ([REGISTRY-CRUD.md §5](REGISTRY-CRUD.md)): an engine marked as
production needs `https`; a host that resolves to a private address is accepted only for an
engine marked as dev and only if its network is on the allowlist as a CIDR.

## 7. Verify

Sign-in: open `https://<PI_HOSTNAME>/` in a private window. You land on the identity provider's
sign-in page, and after signing in on the Inspector.

Server-sent events through the proxy: in the signed-in browser, open
`https://<PI_HOSTNAME>/api/bulk/events`. The tab keeps loading and shows an `event:ping` line
every 15 seconds. A proxy that buffers would show nothing.

The audit log is append-only for the backend's role:

```bash
docker compose -f docker/docker-compose.prod.yml --env-file docker/prod/.env exec \
  -e PGPASSWORD='<INSPECTOR_APP_PASSWORD>' postgres \
  psql -h 127.0.0.1 -U inspector_app -d inspector -c 'DELETE FROM audit_entry'
```

answers `ERROR:  permission denied for table audit_entry`.

## 8. Upgrade, backup, outage

**Backup.** The stack has no backup service. Take a logical dump on a schedule and keep it off
this host:

```bash
docker compose -f docker/docker-compose.prod.yml --env-file docker/prod/.env exec -T postgres \
  pg_dump -U inspector -d inspector -Fc > inspector-$(date +%F).dump
```

Role passwords and grants are not in a dump; after a restore, the `up -d` of step 5 sets them
again. What to back up and how to rehearse a restore:
[OPERATIONS.md §4](OPERATIONS.md), [deploy/README.md](../deploy/README.md).

**Upgrade.** Take a dump. Fetch the files of the new tag: with the bundle, untar the new
`process-inspector-prod.tar.gz` in the parent directory, over this one (it replaces the shipped
files, so first copy a `docker/prod/scope-mapping.yml` you edited; your `.env`, `backend.env` and
`tls/` are not in it); with a clone, `git fetch --depth 1 origin tag <tag>` and
`git checkout <tag>`. Compare `docker/prod/env.example` with your `.env`, set `PI_VERSION`,
run the `up -d` command of step 5. Flyway migrates forward only: going back to an older version
means restoring the dump.

**Changing a password.** Change `INSPECTOR_APP_PASSWORD` and run `up -d`: `db-roles` sets it on
the role before the backend restarts. `POSTGRES_PASSWORD` is only read when the database volume
is created; change the owner's password in Postgres first (`ALTER ROLE inspector PASSWORD ...`),
then in the file.

**Identity provider down.** With `INSPECTOR_BREAK_GLASS_PASSWORD` set, the sealed account signs
in at `https://<PI_HOSTNAME>/break-glass`. Procedure and aftermath: [RUNBOOK.md §4](RUNBOOK.md).

**Operating it.** Health, telemetry and alerts: [OPERATIONS.md](OPERATIONS.md). The proxy does
not publish `/actuator`; scrape the backend from inside the stack's network.

## 9. Known limits

- **Monthly partitions.** The backend creates the coming months' partitions of the audit and
  history tables itself, and the runtime role may not create tables. The log shows
  `partition ... not created` at start. Nothing is lost: rows go to the catch-all partition. But
  from the third month on the backend logs an audit default-partition error on every start and
  daily, and retention
  cannot drop rows that sit there.
- **Expired session.** When a session ends while the page is open, the page shows a user name
  and password form. That form belongs to the development setup and does not work here. Reload
  the page to go to the identity provider.
- **User names.** The UI and the audit log show the identity provider's subject id of a user,
  not the login name.
