#!/usr/bin/env bash
# Selftest for the runtime role's table grants (#918): deploy/sql/audit-roles.sql ALONE must give
# inspector_app SELECT, INSERT, UPDATE, DELETE on every operational table the migrations create.
# The default privilege is SELECT + INSERT only, so a table the file does not name is one whose
# updates and deletes the backend is refused, for everyone who runs the file by hand
# (deploy/README.md, deploy/restore-drill.sh). The compose path must add nothing on top: a second
# grant list in docker/prod/db-roles.sh hides a gap in the file.
#
# Needs no docker and no database: it reads text. Fixture trees first (each planted fault must be
# reported), the real tree last.
#
# The exit status comes from the EXIT trap, not from a last `exit` line, so a later RED commit
# can append cases to this file (docs/landing-rules.md LR-2: a RED file only grows).
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

TMP="$(mktemp -d)"
FAIL=0
trap 'rm -rf "$TMP"; [ "$FAIL" = 0 ] || exit 1' EXIT

ok()  { echo "ok   $1"; }
bad() { echo "FAIL $1"; FAIL=1; }

# full_grants SQL_FILE -> the tables named in a full grant to the runtime role, one per line
full_grants() {
  grep -v '^[[:space:]]*--' "$1" | tr '\n' ' ' | tr ';' '\n' \
    | sed -nE 's/.*GRANT SELECT, INSERT, UPDATE, DELETE ON(.*)TO :"app_role".*/\1/p' \
    | tr -s ', ' '\n' | grep . | sort -u
}

# grants_branch DB_ROLES_SH -> the code lines of its `grants)` case branch (comments dropped)
grants_branch() {
  sed -n '/^  grants)/,/^    ;;/p' "$1" | grep -v '^[[:space:]]*#'
}

# problems MIGRATION_DIR SQL_FILE DB_ROLES_SH MIN_TABLES -> one line per fault, nothing when clean
problems() {
  local migrations="$1" sql="$2" db_roles="$3" min="$4" created granted missing branch calls
  created="$(grep -ohE '^CREATE TABLE[[:space:]]+[a-z_0-9]+' "$migrations"/*.sql | awk '{ print $3 }' \
    | grep -vE '^audit_entry$|^audit_entry_|_default$' | sort -u)"
  granted="$(full_grants "$sql")"
  if [ "$(grep -c . <<<"$created")" -lt "$min" ]; then
    echo "found $(grep -c . <<<"$created") operational tables in the migrations, expected at least $min"
  fi
  missing="$(comm -23 <(echo "$created") <(echo "$granted") | tr '\n' ' ')"
  [ -z "${missing// /}" ] || echo "audit-roles.sql gives the runtime role no UPDATE/DELETE on: $missing"
  if grep -qE '^audit_entry' <<<"$granted"; then
    echo "audit-roles.sql gives the runtime role a full grant on the append-only audit log"
  fi
  branch="$(grants_branch "$db_roles")"
  if grep -q 'GRANT' <<<"$branch"; then
    echo "db-roles.sh grants phase holds its own GRANT text"
  fi
  calls="$(grep -c 'run_psql' <<<"$branch")"
  [ "$calls" = 1 ] || echo "db-roles.sh grants phase makes $calls psql calls, expected 1"
}

# expect NAME WANTED_FRAGMENT MIGRATION_DIR SQL_FILE DB_ROLES_SH: the fault must be reported ('' = clean)
expect() {
  local name="$1" want="$2" got
  got="$(problems "$3" "$4" "$5" 2)"
  if [ -z "$want" ]; then
    if [ -z "$got" ]; then ok "$name"; else bad "$name: $got"; fi
  elif grep -qF "$want" <<<"$got"; then ok "$name"
  else bad "$name: wanted '$want', got '${got:-nothing}'"; fi
}

# --- fixtures -------------------------------------------------------------------------------------
FX="$TMP/fx"
mkdir -p "$FX/mig"
cat >"$FX/mig/V1__a.sql" <<'SQL'
CREATE TABLE audit_entry (id uuid) PARTITION BY RANGE (ts);
CREATE TABLE audit_entry_default PARTITION OF audit_entry DEFAULT;
CREATE TABLE alpha (id int);
SQL
cat >"$FX/mig/V2__b.sql" <<'SQL'
CREATE TABLE beta (id int) PARTITION BY RANGE (ts);
CREATE TABLE beta_default PARTITION OF beta DEFAULT;
SQL
cat >"$FX/good.sql" <<'SQL'
GRANT INSERT, SELECT ON audit_entry TO :"app_role";
-- GRANT SELECT, INSERT, UPDATE, DELETE ON commented_out TO :"app_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON
    alpha,
    beta
    TO :"app_role";
SQL
cat >"$FX/good.sh" <<'SH'
case "$1" in
  grants)
    # GRANT in a comment is not a grant
    run_psql -f "$SQL"
    ;;
esac
SH
sed 's/^    alpha,$//' "$FX/good.sql" >"$FX/missing.sql"
sed 's/^    alpha,$/    alpha, audit_entry,/' "$FX/good.sql" >"$FX/audit.sql"
sed 's/^    alpha,$/    alpha, audit_entry_default,/' "$FX/good.sql" >"$FX/audit-child.sql"
cat >"$FX/extra.sh" <<'SH'
case "$1" in
  grants)
    run_psql -f "$SQL"
    run_psql -f - <<'SQLEOF'
GRANT SELECT, INSERT, UPDATE, DELETE ON alpha TO :"app_role";
SQLEOF
    ;;
esac
SH

expect "fixture-clean-tree-passes" "" "$FX/mig" "$FX/good.sql" "$FX/good.sh"
expect "fixture-unnamed-table-is-reported" "no UPDATE/DELETE on: alpha" "$FX/mig" "$FX/missing.sql" "$FX/good.sh"
expect "fixture-grant-in-db-roles-does-not-count" "no UPDATE/DELETE on: alpha" "$FX/mig" "$FX/missing.sql" "$FX/extra.sh"
expect "fixture-full-grant-on-audit-entry-is-reported" "append-only audit log" "$FX/mig" "$FX/audit.sql" "$FX/good.sh"
expect "fixture-full-grant-on-audit-partition-is-reported" "append-only audit log" "$FX/mig" "$FX/audit-child.sql" "$FX/good.sh"
expect "fixture-grant-text-in-grants-phase-is-reported" "holds its own GRANT text" "$FX/mig" "$FX/good.sql" "$FX/extra.sh"
expect "fixture-second-psql-call-is-reported" "makes 2 psql calls" "$FX/mig" "$FX/good.sql" "$FX/extra.sh"
got="$(problems "$FX/mig" "$FX/good.sql" "$FX/good.sh" 3)"
if grep -qF "found 2 operational tables" <<<"$got"; then ok "fixture-too-few-tables-is-reported"
else bad "fixture-too-few-tables-is-reported: got '${got:-nothing}'"; fi

# --- the real tree --------------------------------------------------------------------------------
real="$(problems "$ROOT/backend/src/main/resources/db/migration" "$ROOT/deploy/sql/audit-roles.sql" \
  "$ROOT/docker/prod/db-roles.sh" 20)"
if [ -z "$real" ]; then ok "audit-roles-sql-alone-grants-every-operational-table"
else
  while IFS= read -r line; do bad "real tree: $line"; done <<<"$real"
fi
