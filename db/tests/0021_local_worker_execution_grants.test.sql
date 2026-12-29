-- Verify task-bound execution grant RLS, immutability and one-way consumption.
BEGIN;
SET LOCAL ROLE ed_table_owner;

DO $test$
DECLARE
  grant_id uuid := '81000000-0000-4000-8000-000000000001';
  tenant_id uuid := '10000000-0000-4000-8000-000000000001';
  workspace_id uuid := '20000000-0000-4000-8000-000000000002';
  orchestration_id uuid := '30000000-0000-4000-8000-000000000003';
  task_id uuid := '40000000-0000-4000-8000-000000000004';
  actor text := 'execution-grant-test-owner';
  digest text := repeat('a', 64);
BEGIN
  INSERT INTO app.tenant_memberships (tenant_id, user_subject, role, status)
  VALUES (tenant_id, actor, 'owner', 'active');
  INSERT INTO app.workspaces (id, tenant_id, name, status)
  VALUES (workspace_id, tenant_id, 'execution grant test', 'active');
  INSERT INTO app.agent_orchestrations (
    id, tenant_id, workspace_id, requested_by_subject, status, max_concurrency, plan_version
  ) VALUES (orchestration_id, tenant_id, workspace_id, actor, 'queued', 1, 'grant-test');
  INSERT INTO app.agent_tasks (
    id, tenant_id, workspace_id, orchestration_id, role, objective, acceptance_criteria,
    status, attempt_count, max_attempts, retryable, idempotency_key, model_policy
  ) VALUES (
    task_id, tenant_id, workspace_id, orchestration_id, 'test-engineer', 'Run bounded tests',
    '[]'::jsonb, 'queued', 0, 1, false, 'grant-test-task',
    '{"requiredCapabilities":["coding"],"billingClass":"free-only","privacyClass":"project-confidential"}'::jsonb
  );
  INSERT INTO app.local_worker_execution_grants (
    id, tenant_id, workspace_id, orchestration_id, task_id, capability,
    task_digest, granted_by_subject, expires_at
  ) VALUES (
    grant_id, tenant_id, workspace_id, orchestration_id, task_id, 'node_builtin_tests',
    digest, actor, now() + interval '10 minutes'
  );

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'app' AND c.relname = 'local_worker_execution_grants'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'execution grant RLS must be enabled and forced';
  END IF;

  IF has_table_privilege('ed_runtime', 'app.local_worker_execution_grants', 'DELETE')
     OR has_table_privilege('ed_runtime', 'app.local_worker_execution_grants', 'TRUNCATE')
     OR NOT has_column_privilege('ed_runtime', 'app.local_worker_execution_grants', 'consumed_at', 'UPDATE')
     OR NOT has_column_privilege('ed_runtime', 'app.local_worker_execution_grants', 'revoked_at', 'UPDATE')
     OR has_column_privilege('ed_runtime', 'app.local_worker_execution_grants', 'task_digest', 'UPDATE') THEN
    RAISE EXCEPTION 'execution grant runtime privileges are too broad or incomplete';
  END IF;

  BEGIN
    UPDATE app.local_worker_execution_grants SET task_digest = repeat('b', 64)
    WHERE id = grant_id;
    RAISE EXCEPTION 'execution grant provenance mutation unexpectedly succeeded';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  UPDATE app.local_worker_execution_grants SET consumed_at = now() WHERE id = grant_id;
  IF (SELECT consumed_at IS NULL FROM app.local_worker_execution_grants WHERE id = grant_id) THEN
    RAISE EXCEPTION 'execution grant consumption was not recorded';
  END IF;

  BEGIN
    UPDATE app.local_worker_execution_grants SET revoked_at = now() WHERE id = grant_id;
    RAISE EXCEPTION 'consumed grant was also revocable';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    DELETE FROM app.local_worker_execution_grants WHERE id = grant_id;
    RAISE EXCEPTION 'execution grant deletion unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$test$;

ROLLBACK;
