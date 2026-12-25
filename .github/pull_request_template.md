## Summary

## Definition of done

- [ ] Tests cover the change (`scripts/ci-local.sh`, plus the engine harness if an integration test moved)
- [ ] Spec-sync: SPECIFICATION.md, ARCHITECTURE.md, or OPERATIONS.md updated if behavior changed
- [ ] One category label for the release notes (`.github/release.yml`): `security`, `bug`, `enhancement`/`ux`, `ops`, `supply-chain`, `docs`, or `ci`/`testing`/`refactor`
- [ ] An operator must act on upgrade? Add the note to `CHANGELOG.md` under Unreleased → Upgrade notes
- [ ] CI is green on this SHA (`scripts/ci-watch.sh`)
