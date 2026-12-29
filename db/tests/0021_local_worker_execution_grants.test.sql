-- Verify task-bound execution grant RLS, immutability and one-way consumption.
BEGIN;
SET LOCAL ROLE ed_table_owner;

DO $test$
DECLARE
  grant_id uuid := '81000000-0000-4000-8000-000000000001';
  tenant_id uuid := '11000000-0000-4000-8000-000000000001';
  workspace_id uuid := '22000000-0000-4000-8000-000000000002';
  orchestration_id uuid := '44000000-0000-4000-8000-000000000004';
  task_id uuid := '55000000-0000-4000-8000-000000000005';
  actor text := 'local-worker-queue-test-user';
  digest text := repeat('a', 64);
BEGIN
  INSERT INTO app.tenants (id, name) VALUES (tenant_id, 'Local worker execution grant test');
  INSERT INTO app.tenant_memberships (tenant_id, user_subject, role, status)
  VALUES (tenant_id, actor, 'owner', 'active');
  INSERT INTO app.workspaces (id, tenant_id, created_by_subject, repository_url)
  VALUES (workspace_id, tenant_id, actor, 'https://github.com/example/local-worker-execution-grant-test');
  INSERT INTO app.agent_orchestrations (
    id, tenant_id, workspace_id, requested_by_subject, status, plan_version
  ) VALUES (orchestration_id, tenant_id, workspace_id, actor, 'queued', 'grant-test');
  INSERT INTO app.agent_tasks (
    id, tenant_id, workspace_id, orchestration_id, role, objective,
    acceptance_criteria, status, idempotency_key, model_policy
  ) VALUES (
    task_id, tenant_id, workspace_id, orchestration_id, 'test-engineer',
    'Run bounded tests', '[]'::jsonb, 'queued', 'grant-test-task', '{}'::jsonb
  );
  INSERT INTO app.operations (
    id, tenant_id, workspace_id, initiated_by_subject, operation_key,
    payload_hash, kind, status, started_at, completed_at
  ) VALUES (
    '99000000-0000-4000-8000-000000000009', tenant_id, workspace_id, actor,
    'execution-grant-snapshot', repeat('6', 64), 'workspace_snapshot',
    'succeeded', now(), now()
  );
  INSERT INTO app.workspace_snapshots (
    id, tenant_id, workspace_id, operation_id, created_by_subject,
    workspace_revision, source_commit, bucket_name, object_key,
    archive_sha256, manifest_sha256, byte_count, file_count,
    status, committed_at
  ) VALUES (
    'aa000000-0000-4000-8000-00000000000a', tenant_id, workspace_id,
    '99000000-0000-4000-8000-000000000009', actor, 0, NULL,
    'test-bucket', 'tenants/' || tenant_id::text || '/workspaces/' || workspace_id::text || '/snapshots/' || repeat('2', 64) || '.snapshot.gz', repeat('2', 64),
    repeat('3', 64), 128, 1, 'committed', now()
  );

  INSERT INTO app.local_worker_execution_grants (
    id, tenant_id, workspace_id, orchestration_id, task_id,
    snapshot_id, snapshot_sha256, workspace_revision, capability,
    task_digest, granted_by_subject, expires_at
  ) VALUES (
    grant_id, tenant_id, workspace_id, orchestration_id, task_id,
    'aa000000-0000-4000-8000-00000000000a', repeat('2', 64), 0, 'node_builtin_tests',
    digest, actor, now() + interval '10 minutes'
  );

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'app' AND c.relname = 'local_worker_execution_grants'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'execution grant RLS must be enabled and forced';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_policy policy
    INNER JOIN pg_class relation ON relation.oid = policy.polrelid
    INNER JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
    WHERE namespace.nspname = 'app'
      AND relation.relname = 'local_worker_jobs'
      AND policy.polname = 'ed_runtime_local_worker_jobs_insert'
      AND pg_get_expr(policy.polwithcheck, policy.polrelid) LIKE '%context_allows_subject%'
      AND pg_get_expr(policy.polwithcheck, policy.polrelid) LIKE '%execution_grant_id%'
  ) THEN
    RAISE EXCEPTION 'worker job insert policy must bind the authenticated approving actor and execution grant';
  END IF;

  IF has_table_privilege('ed_runtime', 'app.local_worker_execution_grants', 'DELETE')
     OR has_table_privilege('ed_runtime', 'app.local_worker_execution_grants', 'TRUNCATE')
     OR NOT has_column_privilege('ed_runtime', 'app.local_worker_execution_grants', 'consumed_at', 'UPDATE')
     OR NOT has_column_privilege('ed_runtime', 'app.local_worker_execution_grants', 'revoked_at', 'UPDATE')
     OR has_column_privilege('ed_runtime', 'app.local_worker_execution_grants', 'task_digest', 'UPDATE')
     OR has_column_privilege('ed_runtime', 'app.local_worker_jobs', 'execution_grant_id', 'UPDATE')
     OR has_column_privilege('ed_runtime', 'app.local_worker_jobs', 'execution_grant_actor_subject', 'UPDATE') THEN
    RAISE EXCEPTION 'execution grant runtime privileges are too broad or incomplete';
  END IF;

  BEGIN
    UPDATE app.local_worker_execution_grants SET task_digest = repeat('b', 64)
    WHERE id = grant_id;
    RAISE EXCEPTION 'execution grant provenance mutation unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    UPDATE app.local_worker_execution_grants SET snapshot_sha256 = repeat('4', 64)
    WHERE id = grant_id;
    RAISE EXCEPTION 'execution grant snapshot mutation unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO app.local_worker_jobs (
      id, tenant_id, workspace_id, orchestration_id, task_id, snapshot_id,
      capability, task_digest, workspace_revision, snapshot_sha256,
      snapshot_bytes, snapshot_files, max_runtime_ms
    ) VALUES (
      '66000000-0000-4000-8000-000000000006', tenant_id, workspace_id,
      orchestration_id, task_id, 'aa000000-0000-4000-8000-00000000000a',
      'node_builtin_tests', digest, 0, repeat('2', 64), 128, 1, 60000
    );
    RAISE EXCEPTION 'worker job without execution grant unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  UPDATE app.local_worker_execution_grants SET consumed_at = now() WHERE id = grant_id;
  IF (SELECT consumed_at IS NULL FROM app.local_worker_execution_grants WHERE id = grant_id) THEN
    RAISE EXCEPTION 'execution grant consumption was not recorded';
  END IF;

  INSERT INTO app.local_worker_jobs (
    id, tenant_id, workspace_id, orchestration_id, task_id, snapshot_id,
    execution_grant_id, execution_grant_actor_subject, capability, task_digest, workspace_revision,
    snapshot_sha256, snapshot_bytes, snapshot_files, max_runtime_ms
  ) VALUES (
    '66000000-0000-4000-8000-000000000007', tenant_id, workspace_id,
    orchestration_id, task_id, 'aa000000-0000-4000-8000-00000000000a',
    grant_id, actor, 'node_builtin_tests', digest, 0, repeat('2', 64), 128, 1, 60000
  );

  BEGIN
    INSERT INTO app.local_worker_jobs (
      id, tenant_id, workspace_id, orchestration_id, task_id, snapshot_id,
      execution_grant_id, execution_grant_actor_subject, capability, task_digest, workspace_revision,
      snapshot_sha256, snapshot_bytes, snapshot_files, max_runtime_ms
    ) VALUES (
      '66000000-0000-4000-8000-000000000008', tenant_id, workspace_id,
      orchestration_id, task_id, 'aa000000-0000-4000-8000-00000000000a',
      grant_id, actor, 'node_builtin_tests', digest, 0, repeat('2', 64), 128, 1, 60000
    );
    RAISE EXCEPTION 'one execution grant authorized multiple worker jobs';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  INSERT INTO app.local_worker_execution_grants (
    id, tenant_id, workspace_id, orchestration_id, task_id,
    snapshot_id, snapshot_sha256, workspace_revision, capability,
    task_digest, granted_by_subject, expires_at
  ) VALUES (
    '81000000-0000-4000-8000-000000000003', tenant_id, workspace_id,
    orchestration_id, task_id, 'aa000000-0000-4000-8000-00000000000a',
    repeat('2', 64), 0, 'node_builtin_tests', repeat('b', 64), actor,
    now() + interval '10 minutes'
  );
  UPDATE app.local_worker_execution_grants SET consumed_at = now()
  WHERE id = '81000000-0000-4000-8000-000000000003';
  BEGIN
    INSERT INTO app.local_worker_jobs (
      id, tenant_id, workspace_id, orchestration_id, task_id, snapshot_id,
      execution_grant_id, execution_grant_actor_subject, capability, task_digest, workspace_revision,
      snapshot_sha256, snapshot_bytes, snapshot_files, max_runtime_ms
    ) VALUES (
      '66000000-0000-4000-8000-000000000009', tenant_id, workspace_id,
      orchestration_id, task_id, 'aa000000-0000-4000-8000-00000000000a',
      '81000000-0000-4000-8000-000000000003', actor, 'node_builtin_tests',
      repeat('b', 64), 0, repeat('4', 64), 128, 1, 60000
    );
    RAISE EXCEPTION 'grant authorized a different snapshot digest';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  INSERT INTO app.local_worker_execution_grants (
    id, tenant_id, workspace_id, orchestration_id, task_id,
    snapshot_id, snapshot_sha256, workspace_revision, capability,
    task_digest, granted_by_subject, expires_at
  ) VALUES (
    '81000000-0000-4000-8000-000000000004', tenant_id, workspace_id,
    orchestration_id, task_id, 'aa000000-0000-4000-8000-00000000000a',
    repeat('2', 64), 0, 'node_builtin_tests', repeat('c', 64), actor,
    now() + interval '10 minutes'
  );
  UPDATE app.local_worker_execution_grants SET consumed_at = now()
  WHERE id = '81000000-0000-4000-8000-000000000004';
  UPDATE app.workspaces SET revision = 1 WHERE id = workspace_id;
  BEGIN
    INSERT INTO app.local_worker_jobs (
      id, tenant_id, workspace_id, orchestration_id, task_id, snapshot_id,
      execution_grant_id, execution_grant_actor_subject, capability, task_digest, workspace_revision,
      snapshot_sha256, snapshot_bytes, snapshot_files, max_runtime_ms
    ) VALUES (
      '66000000-0000-4000-8000-00000000000a', tenant_id, workspace_id,
      orchestration_id, task_id, 'aa000000-0000-4000-8000-00000000000a',
      '81000000-0000-4000-8000-000000000004', actor, 'node_builtin_tests',
      repeat('c', 64), 0, repeat('2', 64), 128, 1, 60000
    );
    RAISE EXCEPTION 'grant authorized a stale workspace snapshot';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    UPDATE app.local_worker_jobs SET execution_grant_actor_subject = 'other@example.test'
    WHERE id = '66000000-0000-4000-8000-000000000007';
    RAISE EXCEPTION 'worker job execution grant actor mutation unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    UPDATE app.local_worker_jobs SET execution_grant_id = NULL
    WHERE id = '66000000-0000-4000-8000-000000000007';
    RAISE EXCEPTION 'worker job execution grant mutation unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    UPDATE app.local_worker_execution_grants SET revoked_at = now() WHERE id = grant_id;
    RAISE EXCEPTION 'consumed grant was also revocable';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  INSERT INTO app.local_worker_execution_grants (
    id, tenant_id, workspace_id, orchestration_id, task_id,
    snapshot_id, snapshot_sha256, workspace_revision, capability,
    task_digest, granted_by_subject, created_at, expires_at
  ) VALUES (
    '81000000-0000-4000-8000-000000000002', tenant_id, workspace_id,
    orchestration_id, task_id, 'aa000000-0000-4000-8000-00000000000a',
    repeat('2', 64), 0, 'node_builtin_tests', digest, actor,
    now() - interval '1 hour', now() - interval '1 minute'
  );
  BEGIN
    UPDATE app.local_worker_execution_grants
    SET consumed_at = now()
    WHERE id = '81000000-0000-4000-8000-000000000002';
    RAISE EXCEPTION 'expired execution grant was consumed';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

END;
$test$;

ROLLBACK;
