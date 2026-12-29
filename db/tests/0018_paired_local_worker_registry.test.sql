-- Integration proof for paired worker registry isolation and nonce uniqueness.
-- Runs against the disposable PostgreSQL database after migration 0018.
BEGIN;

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
     OR has_table_privilege('ed_runtime', 'app.local_worker_request_nonces', 'UPDATE')
     OR has_table_privilege('ed_runtime', 'app.local_worker_request_nonces', 'TRUNCATE')
     OR has_table_privilege('ed_worker_login', 'app.local_workers', 'SELECT')
     OR has_table_privilege('ed_worker_login', 'app.local_worker_request_nonces', 'INSERT') THEN
    RAISE EXCEPTION 'worker registry privileges exceed the intended runtime boundary';
  END IF;

  IF NOT has_table_privilege('ed_runtime', 'app.local_workers', 'SELECT')
     OR NOT has_table_privilege('ed_runtime', 'app.local_workers', 'INSERT')
     OR NOT has_table_privilege('ed_runtime', 'app.local_worker_request_nonces', 'INSERT')
     OR NOT has_table_privilege('ed_runtime', 'app.local_worker_request_nonces', 'DELETE') THEN
    RAISE EXCEPTION 'runtime worker registry privileges are incomplete';
  END IF;
END;
$assert_registry_rls$;

-- Invalid capabilities and malformed key metadata must be rejected by the DB,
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
