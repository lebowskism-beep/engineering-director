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

  IF has_column_privilege('ed_runtime', 'app.local_worker_jobs', 'snapshot_id', 'UPDATE')
     OR has_column_privilege('ed_runtime', 'app.local_worker_jobs', 'snapshot_sha256', 'UPDATE')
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

-- Exercise the real lease/fencing/result state machine as the table owner.
SET ROLE ed_table_owner;
INSERT INTO app.tenants (id, name)
VALUES ('11000000-0000-4000-8000-000000000001', 'Local worker queue test');
INSERT INTO app.tenant_memberships (tenant_id, user_subject, role, status)
VALUES ('11000000-0000-4000-8000-000000000001', 'local-worker-queue-test-user', 'owner', 'active');
INSERT INTO app.workspaces (id, tenant_id, created_by_subject, repository_url)
VALUES (
  '22000000-0000-4000-8000-000000000002',
  '11000000-0000-4000-8000-000000000001',
  'local-worker-queue-test-user',
  'https://github.com/example/local-worker-queue-test'
);
INSERT INTO app.agent_orchestrations (
  id, tenant_id, workspace_id, requested_by_subject, status, plan_version
) VALUES (
  '44000000-0000-4000-8000-000000000004',
  '11000000-0000-4000-8000-000000000001',
  '22000000-0000-4000-8000-000000000002',
  'local-worker-queue-test-user', 'queued', 'test-v1'
);
INSERT INTO app.agent_tasks (
  id, tenant_id, workspace_id, orchestration_id, role, objective,
  acceptance_criteria, status, idempotency_key, model_policy
) VALUES (
  '55000000-0000-4000-8000-000000000005',
  '11000000-0000-4000-8000-000000000001',
  '22000000-0000-4000-8000-000000000002',
  '44000000-0000-4000-8000-000000000004',
  'test-engineer', 'Verify the worker queue state machine',
  '[]'::jsonb, 'queued', 'local-worker-queue-test-task', '{}'::jsonb
);
INSERT INTO app.local_workers (
  id, tenant_id, workspace_id, paired_by_subject, label, key_id, public_key_pem
) VALUES (
  '33000000-0000-4000-8000-000000000003',
  '11000000-0000-4000-8000-000000000001',
  '22000000-0000-4000-8000-000000000002',
  'local-worker-queue-test-user', 'Queue test worker', 'queue-test-key',
  '-----BEGIN PUBLIC KEY-----' || repeat('A', 100) || '-----END PUBLIC KEY-----'
), (
  '33000000-0000-4000-8000-000000000006',
  '11000000-0000-4000-8000-000000000001',
  '22000000-0000-4000-8000-000000000002',
  'local-worker-queue-test-user', 'Paused worker', 'paused-test-key',
  '-----BEGIN PUBLIC KEY-----' || repeat('B', 100) || '-----END PUBLIC KEY-----'
);
UPDATE app.local_workers SET status = 'paused'
WHERE id = '33000000-0000-4000-8000-000000000006';

INSERT INTO app.operations (
  id, tenant_id, workspace_id, initiated_by_subject, operation_key,
  payload_hash, kind, status, started_at, completed_at
) VALUES (
  '99000000-0000-4000-8000-000000000009',
  '11000000-0000-4000-8000-000000000001',
  '22000000-0000-4000-8000-000000000002',
  'local-worker-queue-test-user', 'local-worker-queue-test-snapshot',
  repeat('6', 64), 'workspace_snapshot', 'succeeded', now(), now()
);
INSERT INTO app.workspace_snapshots (
  id, tenant_id, workspace_id, operation_id, created_by_subject,
  workspace_revision, source_commit, bucket_name, object_key,
  archive_sha256, manifest_sha256, byte_count, file_count,
  status, committed_at
) VALUES (
  'aa000000-0000-4000-8000-00000000000a',
  '11000000-0000-4000-8000-000000000001',
  '22000000-0000-4000-8000-000000000002',
  '99000000-0000-4000-8000-000000000009',
  'local-worker-queue-test-user', 0, NULL, 'test-bucket',
  'tenants/11000000-0000-4000-8000-000000000001/workspaces/22000000-0000-4000-8000-000000000002/snapshots/' || repeat('2', 64) || '.snapshot.gz',
  repeat('2', 64), repeat('3', 64), 128, 1, 'committed', now()
);

INSERT INTO app.local_worker_jobs (
  id, tenant_id, workspace_id, orchestration_id, task_id, snapshot_id, capability,
  task_digest, workspace_revision, snapshot_sha256, snapshot_bytes,
  snapshot_files, max_runtime_ms
) VALUES (
  '66000000-0000-4000-8000-000000000006',
  '11000000-0000-4000-8000-000000000001',
  '22000000-0000-4000-8000-000000000002',
  '44000000-0000-4000-8000-000000000004',
  '55000000-0000-4000-8000-000000000005',
  'aa000000-0000-4000-8000-00000000000a',
  'node_builtin_tests', repeat('1', 64), 0, repeat('2', 64), 128, 1, 60000
);

DO $assert_lease_runtime_bound$
DECLARE rejected boolean := false;
BEGIN
  BEGIN
    UPDATE app.local_worker_jobs
    SET status = 'leased',
        attempt_count = 1,
        fencing_token = 1,
        lease_worker_id = '33000000-0000-4000-8000-000000000003',
        lease_expires_at = now() + interval '90 seconds'
    WHERE id = '66000000-0000-4000-8000-000000000006';
  EXCEPTION WHEN check_violation THEN
    rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'worker job lease exceeded its maximum runtime';
  END IF;
END;
$assert_lease_runtime_bound$;

UPDATE app.local_worker_jobs
SET status = 'leased',
    attempt_count = 1,
    fencing_token = 1,
    lease_worker_id = '33000000-0000-4000-8000-000000000003',
    lease_expires_at = now() + interval '30 seconds'
WHERE id = '66000000-0000-4000-8000-000000000006';

INSERT INTO app.local_worker_job_attempts (
  id, tenant_id, workspace_id, job_id, worker_id, attempt_number,
  fencing_token, lease_expires_at
)
SELECT
  '77000000-0000-4000-8000-000000000007',
  tenant_id, workspace_id, id, lease_worker_id, attempt_count,
  fencing_token, lease_expires_at
FROM app.local_worker_jobs
WHERE id = '66000000-0000-4000-8000-000000000006';

-- Renewal may extend the lease, but ownership and fencing identity cannot move.
UPDATE app.local_worker_jobs
SET lease_expires_at = lease_expires_at + interval '10 seconds'
WHERE id = '66000000-0000-4000-8000-000000000006';
UPDATE app.local_worker_job_attempts
SET lease_expires_at = (
  SELECT lease_expires_at FROM app.local_worker_jobs
  WHERE id = '66000000-0000-4000-8000-000000000006'
)
WHERE id = '77000000-0000-4000-8000-000000000007';

DO $assert_fenced_state_is_monotonic$
DECLARE rejected boolean := false;
BEGIN
  BEGIN
    UPDATE app.local_worker_jobs SET fencing_token = 0
    WHERE id = '66000000-0000-4000-8000-000000000006';
  EXCEPTION WHEN check_violation THEN rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'worker job fencing token could be rewound';
  END IF;

  rejected := false;
  BEGIN
    UPDATE app.local_worker_jobs
    SET status = 'queued', lease_worker_id = NULL,
        lease_expires_at = NULL, completed_at = NULL
    WHERE id = '66000000-0000-4000-8000-000000000006';
  EXCEPTION WHEN check_violation THEN rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'an active worker lease could be requeued';
  END IF;

  rejected := false;
  BEGIN
    UPDATE app.local_worker_job_attempts
    SET worker_id = '33000000-0000-4000-8000-000000000006'
    WHERE id = '77000000-0000-4000-8000-000000000007';
  EXCEPTION WHEN check_violation THEN rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'worker attempt ownership could be changed';
  END IF;
END;
$assert_fenced_state_is_monotonic$;

DO $assert_completion_requires_result$
DECLARE rejected boolean := false;
BEGIN
  BEGIN
    UPDATE app.local_worker_job_attempts
    SET status = 'passed', completed_at = now(), result_sha256 = repeat('3', 64)
    WHERE id = '77000000-0000-4000-8000-000000000007';
  EXCEPTION WHEN check_violation THEN
    rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'worker attempt completed without an immutable result';
  END IF;

  rejected := false;
  BEGIN
    UPDATE app.local_worker_jobs
    SET status = 'passed', lease_worker_id = NULL,
        lease_expires_at = NULL, completed_at = now()
    WHERE id = '66000000-0000-4000-8000-000000000006';
  EXCEPTION WHEN check_violation THEN
    rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'worker job completed without a matching result';
  END IF;
END;
$assert_completion_requires_result$;

INSERT INTO app.local_worker_job_results (
  id, tenant_id, workspace_id, job_id, attempt_id, worker_id,
  fencing_token, capability, status, exit_code, snapshot_sha256,
  duration_ms, runtime_id, stdout, stderr, artifacts
)
SELECT
  '88000000-0000-4000-8000-000000000008',
  job.tenant_id, job.workspace_id, job.id, attempt.id, attempt.worker_id,
  attempt.fencing_token, job.capability, 'passed', 0, job.snapshot_sha256,
  12, 'ci-node-24', '', '', '[]'::jsonb
FROM app.local_worker_jobs job
JOIN app.local_worker_job_attempts attempt
  ON attempt.tenant_id = job.tenant_id
 AND attempt.workspace_id = job.workspace_id
 AND attempt.job_id = job.id
WHERE job.id = '66000000-0000-4000-8000-000000000006';

DO $assert_job_requires_completed_attempt$
DECLARE rejected boolean := false;
BEGIN
  BEGIN
    UPDATE app.local_worker_jobs
    SET status = 'passed', lease_worker_id = NULL,
        lease_expires_at = NULL, completed_at = now()
    WHERE id = '66000000-0000-4000-8000-000000000006';
  EXCEPTION WHEN check_violation THEN rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'worker job completed before its attempt was finalized';
  END IF;
END;
$assert_job_requires_completed_attempt$;

UPDATE app.local_worker_job_attempts
SET status = 'passed', completed_at = now(), result_sha256 = repeat('3', 64)
WHERE id = '77000000-0000-4000-8000-000000000007';
UPDATE app.local_worker_jobs
SET status = 'passed', lease_worker_id = NULL,
    lease_expires_at = NULL, completed_at = now()
WHERE id = '66000000-0000-4000-8000-000000000006';

DO $assert_paused_worker_cannot_lease$
DECLARE rejected boolean := false;
BEGIN
  INSERT INTO app.local_worker_jobs (
    id, tenant_id, workspace_id, orchestration_id, task_id, snapshot_id, capability,
    task_digest, workspace_revision, snapshot_sha256, snapshot_bytes,
    snapshot_files, max_runtime_ms
  ) VALUES (
    '66000000-0000-4000-8000-000000000009',
    '11000000-0000-4000-8000-000000000001',
    '22000000-0000-4000-8000-000000000002',
    '44000000-0000-4000-8000-000000000004',
    '55000000-0000-4000-8000-000000000005',
    'aa000000-0000-4000-8000-00000000000a',
    'node_builtin_tests', repeat('4', 64), 0, repeat('2', 64), 128, 1, 60000
  );
  BEGIN
    UPDATE app.local_worker_jobs
    SET status = 'leased',
        attempt_count = 1,
        fencing_token = 1,
        lease_worker_id = '33000000-0000-4000-8000-000000000006',
        lease_expires_at = now() + interval '30 seconds'
    WHERE id = '66000000-0000-4000-8000-000000000009';
  EXCEPTION WHEN check_violation THEN
    rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'paused worker was able to lease a job';
  END IF;
END;
$assert_paused_worker_cannot_lease$;
RESET ROLE;

ROLLBACK;
