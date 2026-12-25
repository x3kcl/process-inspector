# Adoption record

The place for decision D5 of [IMPROVEMENT-PACKAGE-2026-12.md](IMPROVEMENT-PACKAGE-2026-12.md)
(§5 "Adoption", §6 D5): the rule, the date it runs from, and the leading numbers read at every
release.

## The rule (D5)

- **Goal.** One outside fleet uses the console.
- **Signal.** Within 90 days after the announcement is posted, at least one issue, discussion or
  forum reply from somebody who is not the owner and who describes their own install.
- **Fallback.** If the date passes with no such signal: no feature epic starts, outreach only.
  The v0.15 candidates stay closed until the signal is there (D6).
- **The clock.** It starts on the "posted on" date of
  [announcements/flowable-forum-10888.md](announcements/flowable-forum-10888.md). The owner
  posts and fills in that date; until then there is no deadline.

| | Date |
|---|---|
| Announcement posted on | *(not posted)* |
| Signal due by (posted on + 90 days) | *(open)* |
| Signal seen | *(none)*: link the issue, discussion or reply here |

The due date, once the posting date is known (GNU date):

```bash
POSTED=YYYY-MM-DD   # the "posted on" date
date -u -d "$POSTED + 90 days" +%F
```

## Leading numbers, read at every release

Three numbers, none of them the goal: they show whether anybody looked. **Image pulls are not
tracked**: automated pulls (scanners, mirrors, CI) dominate them.

GitHub keeps repository traffic for 14 days only, so the visitor number cannot be read later:
**read all three on the release day**, right after the release is published, and add one row.

| Release | Read on | Downloads of `docker-compose.release.yml`, previous release (final) | Unique visitors, last 14 days | Stars |
|---|---|---|---|---|
| *(first row: the release named in the announcement draft)* | | | | |

What the columns mean:

- **Downloads, previous release (final).** `download_count` of the asset on the release that was
  "latest" until today. The README quick start downloads through `releases/latest/download/`,
  and GitHub counts such a download on the release that was latest at that moment, so on a
  release day the previous release's count is complete. CI does not add to it:
  `scripts/install-smoke.sh` copies the file from the checkout instead of downloading the asset.
- **Unique visitors, last 14 days.** `uniques` of the repository's traffic views, as GitHub
  reports it on the day of reading.
- **Stars.** `stargazers_count` on the day of reading.

### The commands

All three only read. They need the `gh` CLI, signed in; the traffic call needs push access to the
repository (the owner has it), the other two work for anybody.

```bash
REPO=x3kcl/process-inspector
PREV=v0.12.0   # the release that was "latest" before today's

# Downloads of the quick-start compose file on the previous release
gh api "repos/$REPO/releases/tags/$PREV" \
  --jq '.assets[] | select(.name == "docker-compose.release.yml") | .download_count'

# Unique visitors over the last 14 days (GitHub keeps no more)
gh api "repos/$REPO/traffic/views" --jq '.uniques'

# Stars
gh api "repos/$REPO" --jq '.stargazers_count'
```

Optional, for a look across all releases (one line per release that has the asset):

```bash
gh api --paginate "repos/$REPO/releases" \
  --jq '.[] | [.tag_name, (.assets[] | select(.name == "docker-compose.release.yml") | .download_count)] | @tsv'
```
