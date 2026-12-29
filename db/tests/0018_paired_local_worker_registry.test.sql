-- Integration proof for paired worker registry isolation and nonce uniqueness.
-- Runs against the disposable PostgreSQL database after migration 0018.
BEGIN;

-- This disposable proof temporarily assumes the real runtime login role.
-- ROLLBACK below removes the test-only membership.
GRANT ed_runtime_login TO CURRENT_USER;

DO $assert_registry_rls$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    INNER JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'app' AND c.relname = 'local_workers'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_class c
    INNER JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'app' AND c.relname = 'local_worker_request_nonces'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'paired worker registry tables must enforce row-level security';
  END IF;

  IF has_table_privilege('ed_runtime', 'app.local_workers', 'DELETE')
     OR has_table_privilege('ed_runtime', 'app.local_workers', 'TRUNCATE')
     OR has_table_privilege('ed_runtime', 'app.local_worker_request_nonces', 'SELECT')
     OR has_table_privilege('ed_runtime', 'app.local_worker_request_nonces', 'UPDATE')
     OR has_table_privilege('ed_runtime', 'app.local_worker_request_nonces', 'DELETE')
     OR has_table_privilege('ed_runtime', 'app.local_worker_request_nonces', 'TRUNCATE')
     OR has_table_privilege('ed_worker_login', 'app.local_workers', 'SELECT')
     OR has_table_privilege('ed_worker_login', 'app.local_worker_request_nonces', 'INSERT') THEN
    RAISE EXCEPTION 'worker registry privileges exceed the intended runtime boundary';
  END IF;

  IF NOT has_function_privilege('ed_runtime', 'app.lookup_local_worker_for_auth(uuid,text)', 'EXECUTE')
     OR has_function_privilege('ed_worker_login', 'app.lookup_local_worker_for_auth(uuid,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'paired worker identity lookup is not restricted to the application runtime';
  END IF;

  IF NOT has_table_privilege('ed_runtime', 'app.local_workers', 'SELECT')
     OR NOT has_table_privilege('ed_runtime', 'app.local_workers', 'INSERT')
     OR NOT has_table_privilege('ed_runtime', 'app.local_worker_request_nonces', 'INSERT') THEN
    RAISE EXCEPTION 'runtime worker registry privileges are incomplete';
  END IF;
END;
$assert_registry_rls$;

-- Seed one paired worker under the non-login table owner and prove that
-- nonce and request identifiers are each single-use within that worker.
SET ROLE ed_table_owner;
INSERT INTO app.tenants (id, name)
VALUES ('11000000-0000-4000-8000-000000000001', 'Worker registry test');
INSERT INTO app.tenant_memberships (tenant_id, user_subject, role, status)
VALUES ('11000000-0000-4000-8000-000000000001', 'worker-registry-test-user', 'owner', 'active');
INSERT INTO app.workspaces (id, tenant_id, created_by_subject, repository_url)
VALUES (
  '22000000-0000-4000-8000-000000000002',
  '11000000-0000-4000-8000-000000000001',
  'worker-registry-test-user',
  'https://github.com/example/worker-registry-test'
);
INSERT INTO app.local_workers (
  id, tenant_id, workspace_id, paired_by_subject, label, key_id, public_key_pem
) VALUES (
  '33000000-0000-4000-8000-000000000003',
  '11000000-0000-4000-8000-000000000001',
  '22000000-0000-4000-8000-000000000002',
  'worker-registry-test-user',
  'CI worker',
  'ci-worker-key',
  '-----BEGIN PUBLIC KEY-----' || repeat('A', 100) || '-----END PUBLIC KEY-----'
);
INSERT INTO app.local_worker_request_nonces (
  tenant_id, workspace_id, worker_id, nonce, request_id, expires_at
) VALUES (
  '11000000-0000-4000-8000-000000000001',
  '22000000-0000-4000-8000-000000000002',
  '33000000-0000-4000-8000-000000000003',
  'A123456789012345678901',
  '44000000-0000-4000-8000-000000000004',
  now() + interval '3 minutes'
);
DO $assert_nonce_single_use$
DECLARE inserted_rows integer;
BEGIN
  INSERT INTO app.local_worker_request_nonces (
    tenant_id, workspace_id, worker_id, nonce, request_id, expires_at
  ) VALUES (
    '11000000-0000-4000-8000-000000000001',
    '22000000-0000-4000-8000-000000000002',
    '33000000-0000-4000-8000-000000000003',
    'A123456789012345678901',
    '55000000-0000-4000-8000-000000000005',
    now() + interval '3 minutes'
  ) ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS inserted_rows = ROW_COUNT;
  IF inserted_rows <> 0 THEN
    RAISE EXCEPTION 'a consumed worker nonce was accepted twice';
  END IF;

  INSERT INTO app.local_worker_request_nonces (
    tenant_id, workspace_id, worker_id, nonce, request_id, expires_at
  ) VALUES (
    '11000000-0000-4000-8000-000000000001',
    '22000000-0000-4000-8000-000000000002',
    '33000000-0000-4000-8000-000000000003',
    'B123456789012345678901',
    '44000000-0000-4000-8000-000000000004',
    now() + interval '3 minutes'
  ) ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS inserted_rows = ROW_COUNT;
  IF inserted_rows <> 0 THEN
    RAISE EXCEPTION 'a consumed worker request identifier was accepted twice';
  END IF;
END;
$assert_nonce_single_use$;
DO $assert_worker_constraints$
DECLARE rejected boolean;
BEGIN
  rejected := false;
  BEGIN
    INSERT INTO app.local_workers (
      id, tenant_id, workspace_id, paired_by_subject, label, key_id, public_key_pem
    ) VALUES (
      '33000000-0000-4000-8000-000000000004',
      '11000000-0000-4000-8000-000000000001',
      '22000000-0000-4000-8000-000000000002',
      'worker-registry-test-user', 'Bad key', 'bad-key', 'not-a-public-key'
    );
  EXCEPTION WHEN check_violation THEN
    rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'malformed worker public-key envelope was accepted';
  END IF;

  rejected := false;
  BEGIN
    INSERT INTO app.local_workers (
      id, tenant_id, workspace_id, paired_by_subject, label, key_id, public_key_pem, capabilities
    ) VALUES (
      '33000000-0000-4000-8000-000000000005',
      '11000000-0000-4000-8000-000000000001',
      '22000000-0000-4000-8000-000000000002',
      'worker-registry-test-user', 'Bad capability', 'bad-capability-key',
      '-----BEGIN PUBLIC KEY-----' || repeat('A', 100) || '-----END PUBLIC KEY-----',
      ARRAY['arbitrary_shell']::text[]
    );
  EXCEPTION WHEN check_violation THEN
    rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'unsupported worker capability was accepted';
  END IF;
END;
$assert_worker_constraints$;
RESET ROLE;

-- The runtime can retrieve the public key for an exact worker/key pair through
-- the narrowly granted SECURITY DEFINER lookup, without direct table access.
SET ROLE ed_runtime_login;
DO $assert_worker_lookup$
DECLARE found_count integer;
BEGIN
  SELECT count(*) INTO found_count
  FROM app.lookup_local_worker_for_auth(
    '33000000-0000-4000-8000-000000000003',
    'ci-worker-key'
  )
  WHERE status = 'active'
    AND tenant_id = '11000000-0000-4000-8000-000000000001'
    AND workspace_id = '22000000-0000-4000-8000-000000000002'
    AND paired_by_subject = 'worker-registry-test-user';
  IF found_count <> 1 THEN
    RAISE EXCEPTION 'runtime could not resolve the exact paired worker identity';
  END IF;
END;
$assert_worker_lookup$;
RESET ROLE;

-- Invalid capabilities and malformed public-key envelopes must be rejected by the DB,
-- even if an application route accidentally omits a validation step.
DO $assert_worker_constraints$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'app.local_workers'::regclass
      AND conname LIKE '%capabilities_check%'
  ) THEN
    RAISE EXCEPTION 'worker capability constraint is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'app.local_worker_request_nonces'::regclass
      AND contype = 'p'
  ) THEN
    RAISE EXCEPTION 'worker nonce uniqueness constraint is missing';
  END IF;
END;
$assert_worker_constraints$;

ROLLBACK;
