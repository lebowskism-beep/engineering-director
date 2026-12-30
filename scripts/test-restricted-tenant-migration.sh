#!/usr/bin/env bash
set -euo pipefail

: "${TEST_DATABASE_URL:?TEST_DATABASE_URL must point to the disposable CI PostgreSQL service}"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

MIGRATION_PASSWORD="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))')"
echo "::add-mask::$MIGRATION_PASSWORD"

# Create a real non-superuser login and two isolated databases. The migration
# login owns each database and has CREATEROLE, matching the intended migration
# authority without inheriting the postgres service role's superuser bypass.
psql "$TEST_DATABASE_URL" -X -v ON_ERROR_STOP=1 -v migration_password="$MIGRATION_PASSWORD" <<'SQL'
CREATE ROLE ed_migration_ci
  LOGIN INHERIT CREATEROLE NOSUPERUSER NOCREATEDB NOBYPASSRLS
  PASSWORD :'migration_password';
CREATE ROLE ed_legacy_schema_owner
  NOLOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE DATABASE engineering_director_restricted_fresh OWNER ed_migration_ci;
CREATE DATABASE engineering_director_restricted_existing OWNER ed_migration_ci;
SQL

apply_pre_boundary_migrations() {
  local database="$1"
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 <<'SQL'
DO $migration_identity$
BEGIN
  IF session_user <> 'ed_migration_ci'
     OR current_user <> 'ed_migration_ci'
     OR EXISTS (
       SELECT 1
       FROM pg_roles
       WHERE rolname = current_user
         AND (rolsuper OR rolcreatedb OR rolbypassrls OR rolreplication OR NOT rolcreaterole)
     )
     OR (
       SELECT pg_get_userbyid(datdba)
       FROM pg_database
       WHERE datname = current_database()
     ) IS DISTINCT FROM current_user THEN
    RAISE EXCEPTION 'Restricted migration test is not running as the expected non-superuser database owner';
  END IF;
END;
$migration_identity$;
SQL
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    bash -c '
      set -euo pipefail
      for migration in db/migrations/0*.sql; do
        [[ "$(basename "$migration")" == "0014_signed_tenant_rls_boundary.sql" || "$(basename "$migration")" == "0030_durable_chat_conversations.sql" || "$(basename "$migration")" == "0031_nova_chat_assignments.sql" || "$(basename "$migration")" == "0015_provider_quota_ledger.sql" || "$(basename "$migration")" == "0016_model_knowledge_publications.sql" || "$(basename "$migration")" == "0017_knowledge_insight_review_boundary.sql" || "$(basename "$migration")" == "0018_paired_local_worker_registry.sql" || "$(basename "$migration")" == "0019_local_worker_pairing_challenges.sql" || "$(basename "$migration")" == "0020_local_worker_job_queue.sql" || "$(basename "$migration")" == "0021_local_worker_execution_grants.sql" || "$(basename "$migration")" == "0024_orchestration_activity_events.sql" || "$(basename "$migration")" == "0025_orchestration_activity_actor_attribution.sql" || "$(basename "$migration")" == "0026_project_artifacts_registry.sql" || "$(basename "$migration")" == "0027_project_artifact_upload_finalization.sql" || "$(basename "$migration")" == "0028_project_artifact_user_upload_lane.sql" || "$(basename "$migration")" == "0029_external_agent_grants.sql" || "$(basename "$migration")" == "0032_axiom_runtime_mailbox_storage.sql" || "$(basename "$migration")" == "0033_axiom_mailbox_send_operation.sql" || "$(basename "$migration")" == "0034_axiom_runtime_key_lookup.sql" || "$(basename "$migration")" == "0035_nova_mailbox_delivery_service.sql" ]] && continue
        psql -X -v ON_ERROR_STOP=1 -f "$migration"
      done
    '
}

apply_boundary_and_rls_proof() {
  local database="$1"
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/migrations/0014_signed_tenant_rls_boundary.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/migrations/0015_provider_quota_ledger.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/tests/0015_provider_quota_ledger.test.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/migrations/0016_model_knowledge_publications.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/tests/0016_model_knowledge_publications.test.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/migrations/0017_knowledge_insight_review_boundary.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/tests/0017_knowledge_insight_review_boundary.test.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/migrations/0018_paired_local_worker_registry.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/tests/0018_paired_local_worker_registry.test.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/migrations/0019_local_worker_pairing_challenges.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/tests/0019_local_worker_pairing_challenges.test.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/migrations/0020_local_worker_job_queue.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/tests/0020_local_worker_job_queue.test.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/migrations/0021_local_worker_execution_grants.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/tests/0021_local_worker_execution_grants.test.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/migrations/0024_orchestration_activity_events.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/tests/0024_orchestration_activity_events.test.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/migrations/0025_orchestration_activity_actor_attribution.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/tests/0025_orchestration_activity_actor_attribution.test.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/migrations/0026_project_artifacts_registry.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/tests/0026_project_artifacts_registry.test.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/migrations/0027_project_artifact_upload_finalization.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/tests/0027_project_artifact_upload_finalization.test.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/migrations/0028_project_artifact_user_upload_lane.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/tests/0028_project_artifact_user_upload_lane.test.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/migrations/0029_external_agent_grants.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/tests/0029_external_agent_grants.test.sql
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/tests/0014_signed_tenant_rls_boundary.test.sql
}

# Fresh-schema path: migration 0014 creates and owns app_private and app_keys.
apply_pre_boundary_migrations engineering_director_restricted_fresh
apply_boundary_and_rls_proof engineering_director_restricted_fresh

# Exercise the new isolated Axiom schema once under the real restricted
# migration identity. The separate existing-schema proof below intentionally
# remains focused on the older app_private/app_keys ownership transfer.
PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
  PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE=engineering_director_restricted_fresh \
  psql -X -v ON_ERROR_STOP=1 -f db/migrations/0032_axiom_runtime_mailbox_storage.sql
# The migration itself runs above as ed_migration_ci. Exercise the private
# owner-only trigger fixture through the disposable CI administrator connection;
# the separate independent-login proof below still verifies the runtime boundary.
psql "${TEST_DATABASE_URL%/*}/engineering_director_restricted_fresh" \
  -X -v ON_ERROR_STOP=1 -f db/tests/0032_axiom_runtime_mailbox_storage.test.sql
PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
  PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE=engineering_director_restricted_fresh \
  psql -X -v ON_ERROR_STOP=1 -f db/migrations/0033_axiom_mailbox_send_operation.sql
# Exercise the SECURITY DEFINER send operation through its restricted runtime
# EXECUTE grant. The fixture seeds rows as the isolated mailbox owner, then
# switches to ed_axiom_runtime for all send/replay assertions.
psql "${TEST_DATABASE_URL%/*}/engineering_director_restricted_fresh" \
  -X -v ON_ERROR_STOP=1 -f db/tests/0033_axiom_mailbox_send_operation.test.sql

PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
  PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE=engineering_director_restricted_fresh \
  psql -X -v ON_ERROR_STOP=1 -f db/migrations/0034_axiom_runtime_key_lookup.sql
psql "${TEST_DATABASE_URL%/*}/engineering_director_restricted_fresh" \
  -X -v ON_ERROR_STOP=1 -f db/tests/0034_axiom_runtime_key_lookup.test.sql

PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
  PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE=engineering_director_restricted_fresh \
  psql -X -v ON_ERROR_STOP=1 -f db/migrations/0035_nova_mailbox_delivery_service.sql
psql "${TEST_DATABASE_URL%/*}/engineering_director_restricted_fresh" \
  -X -v ON_ERROR_STOP=1 -f db/tests/0035_nova_mailbox_delivery_service.test.sql

# Existing-schema path: a distinct non-login owner holds app_private and
# app_keys. The migration identity receives explicit membership in that owner
# plus CREATE on the schemas, modeling a legitimate pre-existing schema
# handoff. The migration must still transfer both schemas and revoke temporary
# database CREATE from all restricted roles.
psql "${TEST_DATABASE_URL%/*}/engineering_director_restricted_existing" -X -v ON_ERROR_STOP=1 <<'SQL'
CREATE SCHEMA app_private AUTHORIZATION ed_legacy_schema_owner;
CREATE SCHEMA app_keys AUTHORIZATION ed_legacy_schema_owner;
GRANT CREATE ON SCHEMA app_private, app_keys TO ed_migration_ci;
GRANT ed_legacy_schema_owner TO ed_migration_ci WITH ADMIN OPTION;
SQL

apply_pre_boundary_migrations engineering_director_restricted_existing
apply_boundary_and_rls_proof engineering_director_restricted_existing

echo "Restricted migration identity passed fresh-schema and pre-existing-schema ownership tests."


# Prove the dedicated Axiom login over genuinely independent PostgreSQL
# connections. SET ROLE from the migration session is not equivalent.
AXIOM_PASSWORD="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))')"
echo "::add-mask::$AXIOM_PASSWORD"
psql "$TEST_DATABASE_URL" -X -v ON_ERROR_STOP=1 -v axiom_password="$AXIOM_PASSWORD" <<'SQL'
ALTER ROLE ed_axiom_login PASSWORD :'axiom_password';
SQL

verify_axiom_login() {
  local database="$1"
  PGHOST=localhost PGPORT=5432 PGUSER=ed_axiom_login \
    PGPASSWORD="$AXIOM_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 <<'SQL'
DO $assert_actual_axiom_login$
BEGIN
  IF session_user <> 'ed_axiom_login'
     OR current_user <> 'ed_axiom_login'
     OR NOT pg_has_role(session_user, 'ed_axiom_runtime', 'MEMBER')
     OR pg_has_role(session_user, 'ed_runtime', 'MEMBER')
     OR pg_has_role(session_user, 'ed_worker_runtime', 'MEMBER')
     OR has_schema_privilege(session_user, 'app', 'USAGE')
     OR has_table_privilege(session_user, 'axiom_private.runtime_registry', 'SELECT')
     OR has_table_privilege(session_user, 'axiom_private.messages', 'INSERT')
     OR NOT has_function_privilege(session_user, 'axiom_private.lookup_runtime_key(uuid,text)', 'EXECUTE')
     OR NOT has_function_privilege(session_user, 'axiom_private.send_to_nova(uuid,text,uuid,text,text,uuid,uuid,uuid,bytea,jsonb,text)', 'EXECUTE')
     OR has_function_privilege(session_user, 'axiom_private.claim_next_for_nova(integer)', 'EXECUTE')
     OR has_function_privilege(session_user, 'axiom_private.complete_nova_delivery(uuid,text,bigint,bytea,jsonb,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Axiom login has an unexpected identity or privilege';
  END IF;
END;
$assert_actual_axiom_login$;
SQL

  # Prove an allowed SECURITY DEFINER operation works over the actual login.
  PGHOST=localhost PGPORT=5432 PGUSER=ed_axiom_login \
    PGPASSWORD="$AXIOM_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM axiom_private.lookup_runtime_key('00000000-0000-4000-8000-000000000000', 'nonexistent-key')" \
    | grep -Eq '^ *0 * \
      PGPASSWORD="$AXIOM_PASSWORD" PGDATABASE="$database" \
      psql -X -v ON_ERROR_STOP=1 -c 'SELECT * FROM axiom_private.runtime_registry' >/dev/null 2>&1; then
    echo "Axiom login unexpectedly read private mailbox tables in $database."
    return 1
  fi

  if PGHOST=localhost PGPORT=5432 PGUSER=ed_axiom_login \
      PGPASSWORD="$AXIOM_PASSWORD" PGDATABASE="$database" \
      psql -X -v ON_ERROR_STOP=1 -c 'SET ROLE ed_runtime' >/dev/null 2>&1; then
    echo "Axiom login unexpectedly assumed ed_runtime in $database."
    return 1
  fi

  if PGHOST=localhost PGPORT=5432 PGUSER=ed_axiom_login \
      PGPASSWORD="$AXIOM_PASSWORD" PGDATABASE="$database" \
      psql -X -v ON_ERROR_STOP=1 -c 'SET ROLE ed_axiom_mailbox_owner' >/dev/null 2>&1; then
    echo "Axiom login unexpectedly assumed the mailbox owner in $database."
    return 1
  fi
}

verify_axiom_login engineering_director_restricted_fresh

echo "Axiom login passed independent-connection identity and privilege-isolation tests."

# Prove the Nova service login is a distinct machine identity with only the
# narrow claim/renew/complete function surface.
NOVA_PASSWORD="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))')"
echo "::add-mask::$NOVA_PASSWORD"
psql "$TEST_DATABASE_URL" -X -v ON_ERROR_STOP=1 -v nova_password="$NOVA_PASSWORD" <<'SQL'
ALTER ROLE ed_nova_mailbox_login PASSWORD :'nova_password';
SQL

PGHOST=localhost PGPORT=5432 PGUSER=ed_nova_mailbox_login \
  PGPASSWORD="$NOVA_PASSWORD" PGDATABASE=engineering_director_restricted_fresh \
  psql -X -v ON_ERROR_STOP=1 <<'SQL'
DO $assert_actual_nova_login$
BEGIN
  IF session_user <> 'ed_nova_mailbox_login'
     OR current_user <> 'ed_nova_mailbox_login'
     OR NOT pg_has_role(session_user, 'ed_nova_mailbox_runtime', 'MEMBER')
     OR pg_has_role(session_user, 'ed_runtime', 'MEMBER')
     OR pg_has_role(session_user, 'ed_axiom_runtime', 'MEMBER')
     OR pg_has_role(session_user, 'ed_worker_runtime', 'MEMBER')
     OR has_schema_privilege(session_user, 'app', 'USAGE')
     OR has_table_privilege(session_user, 'axiom_private.messages', 'SELECT')
     OR has_table_privilege(session_user, 'axiom_private.deliveries', 'UPDATE') THEN
    RAISE EXCEPTION 'Nova mailbox login has an unexpected identity or privilege';
  END IF;
END;
$assert_actual_nova_login$;
SELECT count(*) FROM axiom_private.claim_next_for_nova(30);
SQL

if PGHOST=localhost PGPORT=5432 PGUSER=ed_nova_mailbox_login \
    PGPASSWORD="$NOVA_PASSWORD" PGDATABASE=engineering_director_restricted_fresh \
    psql -X -v ON_ERROR_STOP=1 -c 'SELECT * FROM axiom_private.messages' >/dev/null 2>&1; then
  echo "Nova mailbox login unexpectedly read private message tables."
  exit 1
fi

for forbidden_role in ed_runtime ed_axiom_runtime ed_axiom_mailbox_owner; do
  if PGHOST=localhost PGPORT=5432 PGUSER=ed_nova_mailbox_login \
      PGPASSWORD="$NOVA_PASSWORD" PGDATABASE=engineering_director_restricted_fresh \
      psql -X -v ON_ERROR_STOP=1 -c "SET ROLE $forbidden_role" >/dev/null 2>&1; then
    echo "Nova mailbox login unexpectedly assumed $forbidden_role."
    exit 1
  fi
done

echo "Nova mailbox login passed independent-connection identity and function-boundary tests."


  if PGHOST=localhost PGPORT=5432 PGUSER=ed_axiom_login \
      PGPASSWORD="$AXIOM_PASSWORD" PGDATABASE="$database" \
      psql -X -v ON_ERROR_STOP=1 -c 'SELECT * FROM axiom_private.runtime_registry' >/dev/null 2>&1; then
    echo "Axiom login unexpectedly read private mailbox tables in $database."
    return 1
  fi

  if PGHOST=localhost PGPORT=5432 PGUSER=ed_axiom_login \
      PGPASSWORD="$AXIOM_PASSWORD" PGDATABASE="$database" \
      psql -X -v ON_ERROR_STOP=1 -c 'SET ROLE ed_runtime' >/dev/null 2>&1; then
    echo "Axiom login unexpectedly assumed ed_runtime in $database."
    return 1
  fi

  if PGHOST=localhost PGPORT=5432 PGUSER=ed_axiom_login \
      PGPASSWORD="$AXIOM_PASSWORD" PGDATABASE="$database" \
      psql -X -v ON_ERROR_STOP=1 -c 'SET ROLE ed_axiom_mailbox_owner' >/dev/null 2>&1; then
    echo "Axiom login unexpectedly assumed the mailbox owner in $database."
    return 1
  fi
}

verify_axiom_login engineering_director_restricted_fresh

echo "Axiom login passed independent-connection identity and privilege-isolation tests."

# Prove the Nova service login is a distinct machine identity with only the
# narrow claim/renew/complete function surface.
NOVA_PASSWORD="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))')"
echo "::add-mask::$NOVA_PASSWORD"
psql "$TEST_DATABASE_URL" -X -v ON_ERROR_STOP=1 -v nova_password="$NOVA_PASSWORD" <<'SQL'
ALTER ROLE ed_nova_mailbox_login PASSWORD :'nova_password';
SQL

PGHOST=localhost PGPORT=5432 PGUSER=ed_nova_mailbox_login \
  PGPASSWORD="$NOVA_PASSWORD" PGDATABASE=engineering_director_restricted_fresh \
  psql -X -v ON_ERROR_STOP=1 <<'SQL'
DO $assert_actual_nova_login$
BEGIN
  IF session_user <> 'ed_nova_mailbox_login'
     OR current_user <> 'ed_nova_mailbox_login'
     OR NOT pg_has_role(session_user, 'ed_nova_mailbox_runtime', 'MEMBER')
     OR pg_has_role(session_user, 'ed_runtime', 'MEMBER')
     OR pg_has_role(session_user, 'ed_axiom_runtime', 'MEMBER')
     OR pg_has_role(session_user, 'ed_worker_runtime', 'MEMBER')
     OR has_schema_privilege(session_user, 'app', 'USAGE')
     OR has_table_privilege(session_user, 'axiom_private.messages', 'SELECT')
     OR has_table_privilege(session_user, 'axiom_private.deliveries', 'UPDATE') THEN
    RAISE EXCEPTION 'Nova mailbox login has an unexpected identity or privilege';
  END IF;
END;
$assert_actual_nova_login$;
SELECT count(*) FROM axiom_private.claim_next_for_nova(30);
SQL

if PGHOST=localhost PGPORT=5432 PGUSER=ed_nova_mailbox_login \
    PGPASSWORD="$NOVA_PASSWORD" PGDATABASE=engineering_director_restricted_fresh \
    psql -X -v ON_ERROR_STOP=1 -c 'SELECT * FROM axiom_private.messages' >/dev/null 2>&1; then
  echo "Nova mailbox login unexpectedly read private message tables."
  exit 1
fi

for forbidden_role in ed_runtime ed_axiom_runtime ed_axiom_mailbox_owner; do
  if PGHOST=localhost PGPORT=5432 PGUSER=ed_nova_mailbox_login \
      PGPASSWORD="$NOVA_PASSWORD" PGDATABASE=engineering_director_restricted_fresh \
      psql -X -v ON_ERROR_STOP=1 -c "SET ROLE $forbidden_role" >/dev/null 2>&1; then
    echo "Nova mailbox login unexpectedly assumed $forbidden_role."
    exit 1
  fi
done

echo "Nova mailbox login passed independent-connection identity and function-boundary tests."
