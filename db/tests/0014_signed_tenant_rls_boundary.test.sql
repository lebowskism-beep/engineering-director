-- Integration proof for the real application RLS boundary.
-- Runs only in the disposable PostgreSQL service used by CI.
BEGIN;

-- The migration identity is not a member of either application login role.
-- Grant itself temporary test-only membership so this single-session proof can
-- SET ROLE to the actual runtime and worker principals. ROLLBACK removes these
-- grants when the proof completes.
GRANT ed_runtime_login, ed_worker_login TO CURRENT_USER;

CREATE TEMP TABLE rls_test_init (id integer);
CREATE FUNCTION pg_temp.set_test_context(
  context_kind text,
  subject text,
  tenant uuid DEFAULT NULL,
  workspace uuid DEFAULT NULL,
  context_purpose text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
AS $function$
DECLARE
  payload text;
  key_material bytea;
  issued_at bigint;
BEGIN
  SELECT signing_key INTO STRICT key_material
  FROM app_keys.context_signing_keys
  WHERE key_id = 'ci-rls-test';

  issued_at := extract(epoch FROM clock_timestamp())::bigint;
  payload := json_build_object(
    'v', '1',
    'kid', 'ci-rls-test',
    'aud', 'engineering-director-db',
    'kind', context_kind,
    'sub', subject,
    'tenant', CASE WHEN tenant IS NULL THEN NULL ELSE tenant::text END,
    'workspace', CASE WHEN workspace IS NULL THEN NULL ELSE workspace::text END,
    'purpose', context_purpose,
    'iat', issued_at::text,
    'exp', (issued_at + 180)::text,
    'nonce', gen_random_uuid()::text
  )::text;

  PERFORM set_config('app.context_payload', payload, true);
  PERFORM set_config(
    'app.context_signature',
    encode(app_private.hmac(convert_to(payload, 'UTF8'), key_material, 'sha256'), 'hex'),
    true
  );
END;
$function$;

-- Seed a CI-only key as its non-login owner.
SET ROLE ed_context_key_owner;
INSERT INTO app_keys.context_signing_keys (key_id, signing_key, key_status)
VALUES ('ci-rls-test', decode(repeat('ab', 32), 'hex'), 'active');
RESET ROLE;

-- Bootstrap a tenant and its first membership using a signed bootstrap context.
SET ROLE ed_context_verifier;
SELECT pg_temp.set_test_context('bootstrap', 'ci-rls-user');
RESET ROLE;
SET ROLE ed_runtime_login;
INSERT INTO app.tenants (id, name)
VALUES ('10000000-0000-4000-8000-000000000001', 'RLS CI tenant');
INSERT INTO app.tenant_memberships (tenant_id, user_subject, role, status)
VALUES ('10000000-0000-4000-8000-000000000001', 'ci-rls-user', 'owner', 'active');
RESET ROLE;

-- Tenant-only scope may list workspaces and create a workspace, but must not
-- read workspace child records.
SET ROLE ed_context_verifier;
SELECT pg_temp.set_test_context(
  'tenant',
  'ci-rls-user',
  '10000000-0000-4000-8000-000000000001'
);
RESET ROLE;
SET ROLE ed_runtime_login;
INSERT INTO app.workspaces (id, tenant_id, created_by_subject, repository_url)
VALUES (
  '20000000-0000-4000-8000-000000000002',
  '10000000-0000-4000-8000-000000000001',
  'ci-rls-user',
  'https://github.com/example/rls-ci'
);
INSERT INTO app.audit_events (tenant_id, actor_subject, workspace_id, event_type, details)
VALUES (
  '10000000-0000-4000-8000-000000000001',
  'ci-rls-user',
  '20000000-0000-4000-8000-000000000002',
  'workspace.created',
  '{}'::jsonb
);
DO $assert_tenant_directory$
BEGIN
  IF (SELECT count(*) FROM app.workspaces) <> 1 THEN
    RAISE EXCEPTION 'tenant scope could not list its workspace directory';
  END IF;
  IF (SELECT count(*) FROM app.project_memory_records) <> 0 THEN
    RAISE EXCEPTION 'tenant-only scope exposed workspace project memory';
  END IF;
END;
$assert_tenant_directory$;
RESET ROLE;

-- Seed a protected child row as the non-login table owner.
SET ROLE ed_table_owner;
INSERT INTO app.project_memory_records (
  id, tenant_id, workspace_id, memory_kind, content, evidence_kind,
  source_ref, sensitivity, token_estimate, observed_at, created_by_subject
) VALUES (
  '30000000-0000-4000-8000-000000000003',
  '10000000-0000-4000-8000-000000000001',
  '20000000-0000-4000-8000-000000000002',
  'project_fact',
  'private RLS test sentinel',
  'explicit_user',
  'ci://rls-boundary',
  'project_confidential',
  1,
  clock_timestamp(),
  'ci-rls-user'
);
RESET ROLE;

-- Tenant directory context still cannot read child data after the row exists.
SET ROLE ed_runtime_login;
DO $assert_tenant_child_denial$
BEGIN
  IF (SELECT count(*) FROM app.project_memory_records) <> 0 THEN
    RAISE EXCEPTION 'tenant-only scope read workspace child data';
  END IF;
END;
$assert_tenant_child_denial$;
RESET ROLE;

-- A workspace claim exposes only that active workspace's child data.
SET ROLE ed_context_verifier;
SELECT pg_temp.set_test_context(
  'tenant',
  'ci-rls-user',
  '10000000-0000-4000-8000-000000000001',
  '20000000-0000-4000-8000-000000000002'
);
RESET ROLE;
SET ROLE ed_runtime_login;
DO $assert_workspace_scope$
BEGIN
  IF (SELECT count(*) FROM app.project_memory_records) <> 1 THEN
    RAISE EXCEPTION 'workspace scope did not expose its own project memory';
  END IF;
END;
$assert_workspace_scope$;

-- A quarantined workspace is hidden from ordinary workspace-scoped
-- operations. Only the signed archive-purpose context can inspect its child
-- data long enough to verify that archival is safe.
UPDATE app.workspaces
SET status = 'quarantined'
WHERE tenant_id = '10000000-0000-4000-8000-000000000001'
  AND id = '20000000-0000-4000-8000-000000000002';
DO $assert_quarantined_denial$
BEGIN
  IF (SELECT count(*) FROM app.project_memory_records) <> 0 THEN
    RAISE EXCEPTION 'ordinary workspace scope read quarantined workspace data';
  END IF;
END;
$assert_quarantined_denial$;
RESET ROLE;

SET ROLE ed_context_verifier;
SELECT pg_temp.set_test_context(
  'tenant',
  'ci-rls-user',
  '10000000-0000-4000-8000-000000000001',
  '20000000-0000-4000-8000-000000000002',
  'archive'
);
RESET ROLE;
SET ROLE ed_runtime_login;
DO $assert_archive_scope$
DECLARE changed_rows integer;
BEGIN
  IF (SELECT count(*) FROM app.project_memory_records) <> 1 THEN
    RAISE EXCEPTION 'archive-purpose context could not inspect quarantined workspace data';
  END IF;

  UPDATE app.project_memory_records
  SET content = 'archive context must remain read-only'
  WHERE id = '30000000-0000-4000-8000-000000000003';
  GET DIAGNOSTICS changed_rows = ROW_COUNT;
  IF changed_rows <> 0 THEN
    RAISE EXCEPTION 'archive-purpose context modified quarantined workspace data';
  END IF;
END;
$assert_archive_scope$;

-- Archival remains possible for the authorized workspace, but removes access
-- to its child data while preserving tenant-directory visibility.
UPDATE app.workspaces
SET status = 'archived'
WHERE tenant_id = '10000000-0000-4000-8000-000000000001'
  AND id = '20000000-0000-4000-8000-000000000002';
DO $assert_archived_scope$
BEGIN
  IF (SELECT count(*) FROM app.project_memory_records) <> 0 THEN
    RAISE EXCEPTION 'archived workspace child data remained visible';
  END IF;
  IF (SELECT count(*) FROM app.workspaces WHERE status = 'archived') <> 1 THEN
    RAISE EXCEPTION 'workspace directory lost archived workspace visibility';
  END IF;
END;
$assert_archived_scope$;
RESET ROLE;

-- The worker login can process only the termination outbox, without signed
-- tenant context, application table access, or signing-key access.
SET ROLE ed_worker_login;
SELECT count(*) FROM app.sprites_exec_termination_outbox;
DO $assert_worker_scope$
BEGIN
  IF has_table_privilege('ed_worker_login', 'app.sprites_exec_termination_outbox', 'SELECT') IS NOT TRUE
     OR has_table_privilege('ed_worker_login', 'app.sprites_exec_termination_outbox', 'UPDATE') IS NOT TRUE
     OR has_table_privilege('ed_worker_login', 'app.sprites_exec_termination_outbox', 'INSERT')
     OR has_table_privilege('ed_worker_login', 'app.sprites_exec_termination_outbox', 'DELETE')
     OR has_table_privilege('ed_worker_login', 'app.sprites_exec_processes', 'SELECT')
     OR has_table_privilege('ed_worker_login', 'app.workspaces', 'SELECT') THEN
    RAISE EXCEPTION 'termination worker has privileges outside its outbox boundary';
  END IF;
END;
$assert_worker_scope$;
RESET ROLE;

-- The normal runtime cannot read the verifier's key table.
DO $assert_key_separation$
BEGIN
  IF has_table_privilege('ed_runtime_login', 'app_keys.context_signing_keys', 'SELECT')
     OR has_table_privilege('ed_worker_login', 'app_keys.context_signing_keys', 'SELECT')
     OR has_table_privilege('ed_runtime_login', 'app_keys.context_signing_keys', 'INSERT')
     OR has_table_privilege('ed_runtime_login', 'app_keys.context_signing_keys', 'UPDATE')
     OR has_table_privilege('ed_runtime_login', 'app_keys.context_signing_keys', 'DELETE') THEN
    RAISE EXCEPTION 'normal runtime can access signing keys';
  END IF;
END;
$assert_key_separation$;

ROLLBACK;
