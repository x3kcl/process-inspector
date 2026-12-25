# Reply draft: Flowable forum thread 10888

| Field | Value |
|---|---|
| status | **draft, not posted** |
| thread | <https://forum.flowable.org/t/is-there-an-open-source-replacement-for-the-flowable-admin-ui-application/10888> |
| posted on | |
| posted by | the owner (nobody else posts it) |
| first release that contains the production install | the release after v0.12.0 (planned: v0.13.0; fill in the tag once it exists) |

Rules for whoever posts it:

- Post only after the release named above is out: the reply links the production install, and
  `docs/INSTALL.md` says its files "exist from the release after v0.12.0 on".
- Fill in "posted on" in the same change that sets the status to "posted". That date starts the
  90-day clock of [docs/ADOPTION.md](../ADOPTION.md).
- Re-check the claims table below against the README of the release you link, and re-read the
  thread first: if somebody already named this project or the question changed, shorten the reply.
- One reply. No cross-posting to other threads.

## Text to post

> For the operations side of the old Admin app (what is failing, why, and fixing it): I maintain
> **Process Inspector**, an open-source (Apache-2.0) operations console for Flowable engines.
>
> - Only the Flowable REST API: nothing is installed in an engine, no engine database is
>   touched. Tested against 6.3, 6.8, 7.1, 7.2 and 8.0.
> - Several independent engines in one view, failures grouped by error class.
> - Read and repair: see why an instance failed, retry, edit a variable, move the token,
>   migrate. With roles, a guard before risky actions, and an audit trail.
>
> Two ways to try it:
>
> 1. Five minutes, with two seeded demo engines: download `docker-compose.release.yml` from the
>    latest release and run it with `--profile demo`
>    (<https://github.com/x3kcl/process-inspector#try-it>). There is also a public demo:
>    <https://pi.naumann.cloud>.
> 2. Production (TLS, sign-in through your OIDC identity provider): the release asset
>    `process-inspector-prod.tar.gz` and
>    <https://github.com/x3kcl/process-inspector/blob/main/docs/INSTALL.md>.
>
> Limits: it is a 0.x project, it ships no engine and needs REST access to yours, and the
> production path needs an OIDC provider that puts groups into the ID token. It is not the only
> open-source option: Flowatch is a browser GUI for Flowable 7+ with a single engine.
>
> If you install it, tell me how it went, good or bad.

Length: about 200 words (`sed -n 's/^> \{0,1\}//p' docs/announcements/flowable-forum-10888.md | wc -w`).

## Claims and their sources

Line numbers are those of the tree this draft was written against (2026-12-25).

| Claim in the text | Source |
|---|---|
| open source, Apache-2.0 | `README.md` lines 57-58 and "License" (line 230) |
| operations console for Flowable engines | `README.md` line 8 |
| only the REST API, nothing installed in an engine, no engine database touched | `README.md` lines 11-13 |
| tested against 6.3, 6.8, 7.1, 7.2 and 8.0 | `README.md` line 62 (and the badge, line 5) |
| several independent engines in one view, grouped by error class | `README.md` lines 8-9, 51-52 |
| see why an instance failed, retry, edit a variable, move the token, migrate | `README.md` lines 9-10 |
| roles, a guard before risky actions, an audit trail | `README.md` lines 10-11 |
| `docker-compose.release.yml` with `--profile demo`, two seeded demo engines | `README.md` lines 29-31 |
| public demo at pi.naumann.cloud | `README.md` line 23 |
| production install: TLS, OIDC sign-in | `README.md` line 44; `docs/INSTALL.md` lines 3-5 |
| release asset `process-inspector-prod.tar.gz` | `docs/INSTALL.md` section 2 ("Download the bundle") |
| 0.x project | `README.md` "Status" (latest release v0.12.0) |
| ships no engine, needs REST access to yours | `docs/INSTALL.md` lines 18-19 and section 1 (last prerequisite) |
| the OIDC provider must put groups into the ID token | `docs/INSTALL.md` section 1 |
| Flowatch: browser GUI for Flowable 7+, one engine | `README.md` lines 53-54 |

Not claimed, on purpose: that this is the only open-source replacement, a number of users or
installs, anything about image pulls, and anything about modeling or deploying definitions.
