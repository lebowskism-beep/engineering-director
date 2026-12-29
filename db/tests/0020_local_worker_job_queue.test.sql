-- Integration proof for durable local-worker jobs, fencing and result immutability.
BEGIN;

DO $assert_local_worker_job_privileges$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'app' AND c.relname = 'local_worker_jobs'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'app' AND c.relname = 'local_worker_job_attempts'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'app' AND c.relname = 'local_worker_job_results'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'worker job, attempt and result tables must force row-level security';
  END IF;

  IF has_table_privilege('ed_runtime', 'app.local_worker_job_results', 'UPDATE')
     OR has_table_privilege('ed_runtime', 'app.local_worker_job_results', 'DELETE')
     OR has_table_privilege('ed_runtime', 'app.local_worker_job_results', 'TRUNCATE')
     OR has_table_privilege('ed_worker_login', 'app.local_worker_jobs', 'SELECT')
     OR has_table_privilege('ed_worker_login', 'app.local_worker_job_attempts', 'INSERT')
     OR has_table_privilege('ed_worker_login', 'app.local_worker_job_results', 'INSERT') THEN
    RAISE EXCEPTION 'worker queue privileges exceed the intended runtime boundary';
  END IF;

  IF has_column_privilege('ed_runtime', 'app.local_worker_jobs', 'snapshot_sha256', 'UPDATE')
     OR has_column_privilege('ed_runtime', 'app.local_worker_jobs', 'capability', 'UPDATE')
     OR has_column_privilege('ed_runtime', 'app.local_worker_jobs', 'task_id', 'UPDATE') THEN
    RAISE EXCEPTION 'runtime can mutate immutable worker job provenance';
  END IF;

  IF NOT has_table_privilege('ed_runtime', 'app.local_worker_jobs', 'SELECT')
     OR NOT has_table_privilege('ed_runtime', 'app.local_worker_jobs', 'INSERT')
     OR NOT has_column_privilege('ed_runtime', 'app.local_worker_jobs', 'fencing_token', 'UPDATE')
     OR NOT has_table_privilege('ed_runtime', 'app.local_worker_job_attempts', 'INSERT')
     OR NOT has_column_privilege('ed_runtime', 'app.local_worker_job_attempts', 'result_sha256', 'UPDATE')
     OR NOT has_table_privilege('ed_runtime', 'app.local_worker_job_results', 'INSERT') THEN
    RAISE EXCEPTION 'runtime worker queue privileges are incomplete';
  END IF;
END;
$assert_local_worker_job_privileges$;

-- The worker result ledger is append-only at the SQL privilege boundary.
DO $assert_result_shape$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'app.local_worker_jobs'::regclass
      AND tgname = 'local_worker_jobs_enforce_state'
      AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'app.local_worker_job_attempts'::regclass
      AND tgname = 'local_worker_attempts_enforce_state'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'worker queue lease and terminal-result triggers are missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'app.local_worker_job_results'::regclass
      AND conname LIKE '%artifacts_check%'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'app.local_worker_jobs'::regclass
      AND conname LIKE '%status_check%'
  ) THEN
    RAISE EXCEPTION 'worker queue payload and state constraints are missing';
  END IF;
END;
$assert_result_shape$;

ROLLBACK;
