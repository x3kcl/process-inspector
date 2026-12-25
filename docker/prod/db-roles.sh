#!/bin/sh
# db-roles.sh roles|grants: the two phases of deploy/sql/audit-roles.sql for docker-compose.prod.yml.
#
#   roles   before the backend starts: create inspector_app / inspector_ops, set the runtime
#           password, and set the default privileges the backend needs to boot (Flyway creates
#           the tables as the owner; schema validation then reads them as inspector_app).
#   grants  once the backend is healthy (Flyway has migrated): the whole file, which narrows
#           audit_entry to append-only and gives the operational tables their full grants,
#           then the full grants for the tables the file does not name yet.
#
# The file cannot run whole before the tables exist: its grant section stops at the first
# missing table. So `roles` runs the file up to its "Phase 2" comment and adds the default
# privileges itself, in the file's own words.
# Runs in the postgres image as the owner role (libpq reads PGHOST, PGUSER, PGPASSWORD, PGDATABASE).
set -eu
SQL="${PI_ROLES_SQL:-/sql/audit-roles.sql}"
APP_ROLE=inspector_app
OPS_ROLE=inspector_ops

run_psql() {
  psql -X -q -v ON_ERROR_STOP=1 \
    -v owner="$PGUSER" -v db="$PGDATABASE" -v app_role="$APP_ROLE" -v ops_role="$OPS_ROLE" \
    -v app_password="$INSPECTOR_APP_PASSWORD" "$@"
}

case "${1:-}" in
  roles)
    grep -q '^-- Phase 2' "$SQL" || {
      echo "db-roles: no '-- Phase 2' line in $SQL, cannot tell the role section from the grants" >&2
      exit 1
    }
    {
      sed '/^-- Phase 2/,$d' "$SQL"
      cat <<'SQLEOF'
GRANT CONNECT ON DATABASE :"db" TO :"app_role", :"ops_role";
GRANT USAGE ON SCHEMA public TO :"app_role", :"ops_role";
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner" IN SCHEMA public
    GRANT SELECT, INSERT ON TABLES TO :"app_role";
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner" IN SCHEMA public
    GRANT USAGE ON SEQUENCES TO :"app_role";
SQLEOF
    } | run_psql -f -
    echo "db-roles: roles $APP_ROLE and $OPS_ROLE are ready"
    ;;
  grants)
    run_psql -f "$SQL"
    # The file names only the tables that existed when it was written; a table added since gets
    # the default SELECT + INSERT, and the backend's updates and deletes on it are refused.
    # audit_entry and its partitions are not in this list: they stay append-only.
    # scripts/prod-compose-selftest.sh checks the list against the migrations.
    run_psql -f - <<'SQLEOF'
GRANT SELECT, INSERT, UPDATE, DELETE ON
    access_grant_proposal, error_group_ack, group_fleet_grant, group_scope_grant,
    incident, incident_episode, incident_occurrence,
    migration_analysis, migration_hierarchy_group, migration_hierarchy_plan,
    protected_definition, registry_write_proposal, shared_view, triage_start_by_key
    TO :"app_role";
SQLEOF
    echo "db-roles: grants applied"
    ;;
  *)
    echo "usage: db-roles.sh roles|grants" >&2
    exit 2
    ;;
esac
