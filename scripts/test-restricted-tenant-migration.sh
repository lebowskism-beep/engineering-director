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

for database in engineering_director_restricted_fresh engineering_director_restricted_existing; do
  psql "${TEST_DATABASE_URL%/*}/$database" -X -v ON_ERROR_STOP=1 \
    -v migration_role=ed_migration_ci \
    -f db/provision/axiom-mailbox-roles.sql
done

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
        case "$(basename "$migration")" in
          0014_signed_tenant_rls_boundary.sql|0030_durable_chat_conversations.sql|0031_nova_chat_assignments.sql|0015_provider_quota_ledger.sql|0016_model_knowledge_publications.sql|0017_knowledge_insight_review_boundary.sql|0018_paired_local_worker_registry.sql|0019_local_worker_pairing_challenges.sql|0020_local_worker_job_queue.sql|0021_local_worker_execution_grants.sql|0024_orchestration_activity_events.sql|0025_orchestration_activity_actor_attribution.sql|0026_project_artifacts_registry.sql|0027_project_artifact_upload_finalization.sql|0028_project_artifact_user_upload_lane.sql|0029_external_agent_grants.sql|0032_axiom_runtime_mailbox_storage.sql|0033_axiom_mailbox_send_operation.sql|0034_axiom_runtime_key_lookup.sql|0035_nova_mailbox_delivery_service.sql|0036_axiom_runtime_inbox_operations.sql|0037_axiom_runtime_lease_renewal.sql|0038_axiom_workspace_lifecycle_revocation.sql|0039_axiom_runtime_key_pem_newline.sql|0040_axiom_operator_control_plane.sql|0041_axiom_runtime_registration.sql|0042_axiom_runtime_lifecycle_and_key_rotation.sql|0043_axiom_workspace_grant_idempotency.sql|0044_axiom_operator_output_column_qualification.sql|0045_orchestration_task_execution_target.sql|0046_local_worker_orchestration_task_lease_binding.sql|0047_local_worker_evidence_acceptance_lease_release.sql)
            continue
            ;;
        esac
        printf "Applying restricted migration %s\n" "$(basename "$migration")"
        psql -X -v ON_ERROR_STOP=1 -f "$migration"
      done
    ' _ "$database"
}

test_axiom_operator_independent_login() {
  local database="$1"
  local database_url="${TEST_DATABASE_URL%/*}/$database"
  local runtime_password context_material payload_b64 context_signature

  runtime_password="$(openssl rand -hex 24)"
  psql "$database_url" -X -v ON_ERROR_STOP=1 -v runtime_password="$runtime_password" <<'SQL'
ALTER ROLE ed_runtime_login PASSWORD :'runtime_password';
BEGIN;
SET ROLE ed_context_key_owner;
INSERT INTO app_keys.context_signing_keys(key_id, signing_key, key_status)
VALUES ('ci-axiom-independent-login', decode(repeat('a7', 32), 'hex'), 'active');
RESET ROLE;
SET ROLE ed_table_owner;
INSERT INTO app.tenants(id, name)
VALUES ('14000000-0000-4000-8000-000000000049', 'Axiom independent login proof');
INSERT INTO app.tenant_memberships(tenant_id, user_subject, role, status)
VALUES ('14000000-0000-4000-8000-000000000049', 'axiom-independent-login-owner', 'owner', 'active');
INSERT INTO app.workspaces(id, tenant_id, created_by_subject, repository_url)
VALUES (
  '24000000-0000-4000-8000-000000000049',
  '14000000-0000-4000-8000-000000000049',
  'axiom-independent-login-owner',
  'https://github.com/example/axiom-independent-login-proof'
);
RESET ROLE;
COMMIT;
SQL

  context_key_probe="$(PGOPTIONS='-c role=ed_context_verifier' psql "$database_url" -X -q -At -F '|' -v ON_ERROR_STOP=1 <<'SQL'
SELECT count(*)::text || '|' ||
       COALESCE(max(octet_length(signing_key))::text, '0') || '|' ||
       COALESCE(max(encode(app_private.hmac(convert_to('axiom-probe', 'UTF8'), signing_key, 'sha256'), 'hex')), 'NULL')
FROM app_keys.context_signing_keys
WHERE key_id = 'ci-axiom-independent-login';
SQL
)"
  if [[ ! "$context_key_probe" =~ ^1\|32\|[0-9a-f]{64}$ ]]; then
    echo "Axiom independent-login context signing key probe failed: ${context_key_probe:-empty}" >&2
    return 1
  fi

  context_material="$(PGOPTIONS='-c role=ed_context_verifier' psql "$database_url" -X -q -At -F '|' -v ON_ERROR_STOP=1 <<'SQL'
WITH signing AS (
  SELECT signing_key
  FROM app_keys.context_signing_keys
  WHERE key_id = 'ci-axiom-independent-login'
),
stamp AS (
  SELECT extract(epoch FROM clock_timestamp())::bigint AS issued_at
),
payload AS (
  SELECT json_build_object(
    'v', '1',
    'kid', 'ci-axiom-independent-login',
    'aud', 'engineering-director-db',
    'kind', 'tenant',
    'sub', 'axiom-independent-login-owner',
    'tenant', '14000000-0000-4000-8000-000000000049',
    'workspace', '24000000-0000-4000-8000-000000000049',
    'purpose', NULL,
    'iat', issued_at::text,
    'exp', (issued_at + 180)::text,
    'nonce', gen_random_uuid()::text
  )::text AS payload
  FROM stamp
)
SELECT replace(encode(convert_to(payload.payload, 'UTF8'), 'base64'), E'\n', '') || '|' ||
       encode(app_private.hmac(convert_to(payload.payload, 'UTF8'), signing.signing_key, 'sha256'), 'hex')
FROM payload CROSS JOIN signing;
SQL
)"
  IFS='|' read -r payload_b64 context_signature <<< "$context_material"
  if [[ -z "$payload_b64" || -z "$context_signature" ]]; then
    echo "Failed to create a signed Axiom operator test context" >&2
    return 1
  fi

  PGHOST=localhost PGPORT=5432 PGUSER=ed_runtime_login PGPASSWORD="$runtime_password" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -v payload_b64="$payload_b64" -v context_signature="$context_signature" <<'SQL'
BEGIN;
SELECT set_config('app.context_payload', convert_from(decode(:'payload_b64', 'base64'), 'UTF8'), true);
SELECT set_config('app.context_signature', :'context_signature', true);
DO $assert_independent_axiom_login$
DECLARE
  created_count integer;
  direct_access_denied boolean := false;
BEGIN
  IF session_user <> 'ed_runtime_login' OR current_user <> 'ed_runtime_login' THEN
    RAISE EXCEPTION 'Axiom operator proof did not use an independent ed_runtime_login connection';
  END IF;
  IF NOT has_function_privilege(current_user,
       'axiom_private.operator_create_pairing_challenge_idempotent(uuid,uuid,uuid,text,text,text,text,bytea,text,text,text)', 'EXECUTE')
     OR has_function_privilege(current_user,
       'axiom_private.operator_create_pairing_challenge(uuid,uuid,uuid,uuid,text,text,text,text,bytea,text,text,text)', 'EXECUTE')
     OR has_function_privilege(current_user,
       'app_private.verified_axiom_operator_subject(uuid,uuid)', 'EXECUTE')
     OR has_table_privilege(current_user, 'axiom_private.runtime_registry', 'SELECT')
     OR has_table_privilege(current_user, 'axiom_private.pairing_challenges', 'SELECT')
     OR has_table_privilege(current_user, 'axiom_private.operator_audit_events', 'SELECT') THEN
    RAISE EXCEPTION 'Independent app login has an invalid Axiom operator privilege graph';
  END IF;

  BEGIN
    PERFORM 1 FROM axiom_private.runtime_registry LIMIT 1;
    RAISE EXCEPTION 'Independent app login unexpectedly read Axiom runtime registry';
  EXCEPTION WHEN insufficient_privilege THEN
    direct_access_denied := true;
  END;
  IF NOT direct_access_denied THEN
    RAISE EXCEPTION 'Axiom runtime table access was not denied';
  END IF;

  SELECT count(*) INTO created_count
  FROM axiom_private.operator_create_pairing_challenge_idempotent(
    '14000000-0000-4000-8000-000000000049',
    '24000000-0000-4000-8000-000000000049',
    '34000000-0000-4000-8000-000000000049',
    'independent-login-key',
    'Independent Login Proof',
    E'-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAERERERERERERERERERERERERERERERERERERERERERE=\n-----END PUBLIC KEY-----\n',
    encode(pg_catalog.sha256(convert_to(
      E'-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAERERERERERERERERERERERERERERERERERERERERERE=\n-----END PUBLIC KEY-----\n',
      'UTF8'
    )), 'hex'),
    decode(repeat('12', 32), 'hex'),
    'ci', 'restricted-migration', 'independent-login'
  );
  IF created_count <> 1 THEN
    RAISE EXCEPTION 'Independent app login could not invoke the narrow operator registration function';
  END IF;
END;
$assert_independent_axiom_login$;
ROLLBACK;
SQL

  psql "$database_url" -X -v ON_ERROR_STOP=1 <<'SQL'
ALTER ROLE ed_runtime_login PASSWORD NULL;
BEGIN;
SET ROLE ed_table_owner;
DELETE FROM app.workspaces WHERE id = '24000000-0000-4000-8000-000000000049';
DELETE FROM app.tenant_memberships WHERE tenant_id = '14000000-0000-4000-8000-000000000049';
DELETE FROM app.tenants WHERE id = '14000000-0000-4000-8000-000000000049';
RESET ROLE;
SET ROLE ed_context_key_owner;
DELETE FROM app_keys.context_signing_keys WHERE key_id = 'ci-axiom-independent-login';
RESET ROLE;
COMMIT;
SQL
}

apply_boundary_and_rls_proof() {
  local database="$1"
  PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
    PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE="$database" \
    psql -X -v ON_ERROR_STOP=1 -f db/migrations/0014_signed_tenant_rls_boundary.sql
  psql "${TEST_DATABASE_URL%/*}/$database" -X -v ON_ERROR_STOP=1 \
    -f db/provision/axiom-mailbox-context-grants.sql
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

PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
  PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE=engineering_director_restricted_fresh \
  psql -X -v ON_ERROR_STOP=1 -f db/migrations/0036_axiom_runtime_inbox_operations.sql
psql "${TEST_DATABASE_URL%/*}/engineering_director_restricted_fresh" \
  -X -v ON_ERROR_STOP=1 -f db/tests/0036_axiom_runtime_inbox_operations.test.sql

PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
  PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE=engineering_director_restricted_fresh \
  psql -X -v ON_ERROR_STOP=1 -f db/migrations/0037_axiom_runtime_lease_renewal.sql
psql "${TEST_DATABASE_URL%/*}/engineering_director_restricted_fresh" \
  -X -v ON_ERROR_STOP=1 -f db/tests/0037_axiom_runtime_lease_renewal.test.sql

PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
  PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE=engineering_director_restricted_fresh \
  psql -X -v ON_ERROR_STOP=1 -f db/migrations/0038_axiom_workspace_lifecycle_revocation.sql
psql "${TEST_DATABASE_URL%/*}/engineering_director_restricted_fresh" \
  -X -v ON_ERROR_STOP=1 -f db/tests/0038_axiom_workspace_lifecycle_revocation.test.sql
PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
  PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE=engineering_director_restricted_fresh \
  psql -X -v ON_ERROR_STOP=1 -f db/migrations/0039_axiom_runtime_key_pem_newline.sql
psql "${TEST_DATABASE_URL%/*}/engineering_director_restricted_fresh" \
  -X -v ON_ERROR_STOP=1 -f db/tests/0039_axiom_runtime_key_pem_newline.test.sql
PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
  PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE=engineering_director_restricted_fresh \
  psql -X -v ON_ERROR_STOP=1 -f db/migrations/0040_axiom_operator_control_plane.sql
PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
  PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE=engineering_director_restricted_fresh \
  psql -X -v ON_ERROR_STOP=1 -f db/migrations/0041_axiom_runtime_registration.sql
PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
  PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE=engineering_director_restricted_fresh \
  psql -X -v ON_ERROR_STOP=1 -f db/migrations/0042_axiom_runtime_lifecycle_and_key_rotation.sql
PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
  PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE=engineering_director_restricted_fresh \
  psql -X -v ON_ERROR_STOP=1 -f db/migrations/0043_axiom_workspace_grant_idempotency.sql
PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
  PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE=engineering_director_restricted_fresh \
  psql -X -v ON_ERROR_STOP=1 -f db/migrations/0044_axiom_operator_output_column_qualification.sql
PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
  PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE=engineering_director_restricted_fresh \
  psql -X -v ON_ERROR_STOP=1 -f db/migrations/0045_orchestration_task_execution_target.sql
PGHOST=localhost PGPORT=5432 PGUSER=ed_migration_ci \
  PGPASSWORD="$MIGRATION_PASSWORD" PGDATABASE=engineering_director_restricted_fresh \
  psql -X -v ON_ERROR_STOP=1 -f db/migrations/0046_local_worker_orchestration_task_lease_binding.sql
psql "${TEST_DATABASE_URL%/*}/engineering_director_restricted_fresh" \
  -X -v ON_ERROR_STOP=1 -f db/tests/0040_axiom_operator_control_plane.test.sql
psql "${TEST_DATABASE_URL%/*}/engineering_director_restricted_fresh" \
  -X -v ON_ERROR_STOP=1 -f db/tests/0041_axiom_runtime_registration.test.sql
psql "${TEST_DATABASE_URL%/*}/engineering_director_restricted_fresh" \
  -X -v ON_ERROR_STOP=1 -f db/tests/0042_axiom_runtime_lifecycle_and_key_rotation.test.sql
psql "${TEST_DATABASE_URL%/*}/engineering_director_restricted_fresh" \
  -X -v ON_ERROR_STOP=1 -f db/tests/0045_orchestration_task_execution_target.test.sql
psql "${TEST_DATABASE_URL%/*}/engineering_director_restricted_fresh" \
  -X -v ON_ERROR_STOP=1 -f db/tests/0046_local_worker_orchestration_task_lease_binding.test.sql
test_axiom_operator_independent_login engineering_director_restricted_fresh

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
     OR has_function_privilege(session_user, 'axiom_private.renew_nova_lease(uuid,text,bigint,integer)', 'EXECUTE')
     OR has_function_privilege(session_user, 'axiom_private.complete_nova_delivery(uuid,text,bigint,bytea,jsonb,text)', 'EXECUTE')
     OR NOT has_function_privilege(session_user, 'axiom_private.claim_next_for_axiom(uuid,text,uuid,text,text,uuid,integer)', 'EXECUTE')
     OR NOT has_function_privilege(session_user, 'axiom_private.acknowledge_for_axiom(uuid,text,uuid,text,text,uuid,uuid,text,bigint)', 'EXECUTE')
     OR NOT has_function_privilege(session_user, 'axiom_private.renew_for_axiom(uuid,text,uuid,text,text,uuid,uuid,text,bigint,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Axiom login has an unexpected identity or privilege';
  END IF;
END;
$assert_actual_axiom_login$;
SQL

  # Prove the allowed public-key lookup function works over the actual login.
  local lookup_count
  lookup_count="$(PGHOST=localhost PGPORT=5432 PGUSER=ed_axiom_login \
    PGPASSWORD="$AXIOM_PASSWORD" PGDATABASE="$database" \
    psql -X -A -t -v ON_ERROR_STOP=1 \
      -c "SELECT count(*) FROM axiom_private.lookup_runtime_key('00000000-0000-4000-8000-000000000000', 'nonexistent-key')")"
  if [[ "$lookup_count" != "0" ]]; then
    echo "Axiom login could not execute the narrow public-key lookup in $database."
    return 1
  fi

  if PGHOST=localhost PGPORT=5432 PGUSER=ed_axiom_login \
      PGPASSWORD="$AXIOM_PASSWORD" PGDATABASE="$database" \
      psql -X -v ON_ERROR_STOP=1 -c 'SELECT * FROM axiom_private.runtime_registry' >/dev/null 2>&1; then
    echo "Axiom login unexpectedly read private mailbox tables in $database."
    return 1
  fi

  for forbidden_role in ed_runtime ed_axiom_mailbox_owner ed_nova_mailbox_runtime; do
    if PGHOST=localhost PGPORT=5432 PGUSER=ed_axiom_login \
        PGPASSWORD="$AXIOM_PASSWORD" PGDATABASE="$database" \
        psql -X -v ON_ERROR_STOP=1 -c "SET ROLE $forbidden_role" >/dev/null 2>&1; then
      echo "Axiom login unexpectedly assumed $forbidden_role in $database."
      return 1
    fi
  done
}

verify_axiom_login engineering_director_restricted_fresh

echo "Axiom login passed independent-connection identity, function-grant, and privilege-isolation tests."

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
     OR has_table_privilege(session_user, 'axiom_private.deliveries', 'UPDATE')
     OR has_function_privilege(session_user, 'axiom_private.lookup_runtime_key(uuid,text)', 'EXECUTE')
     OR has_function_privilege(session_user, 'axiom_private.send_to_nova(uuid,text,uuid,text,text,uuid,uuid,uuid,bytea,jsonb,text)', 'EXECUTE')
     OR NOT has_function_privilege(session_user, 'axiom_private.claim_next_for_nova(integer)', 'EXECUTE')
     OR NOT has_function_privilege(session_user, 'axiom_private.renew_nova_lease(uuid,text,bigint,integer)', 'EXECUTE')
     OR NOT has_function_privilege(session_user, 'axiom_private.complete_nova_delivery(uuid,text,bigint,bytea,jsonb,text)', 'EXECUTE')
     OR has_function_privilege(session_user, 'axiom_private.claim_next_for_axiom(uuid,text,uuid,text,text,uuid,integer)', 'EXECUTE')
     OR has_function_privilege(session_user, 'axiom_private.acknowledge_for_axiom(uuid,text,uuid,text,text,uuid,uuid,text,bigint)', 'EXECUTE')
     OR has_function_privilege(session_user, 'axiom_private.renew_for_axiom(uuid,text,uuid,text,text,uuid,uuid,text,bigint,integer)', 'EXECUTE') THEN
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
