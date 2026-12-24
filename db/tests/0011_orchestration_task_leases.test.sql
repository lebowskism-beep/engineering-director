-- Verify lease state constraints and worker fencing fields in PostgreSQL.
BEGIN;

INSERT INTO app.tenants (id, name) VALUES
  ('c1000000-0000-4000-8000-000000000001', 'Lease test tenant');
INSERT INTO app.tenant_memberships (tenant_id, user_subject, role) VALUES
  ('c1000000-0000-4000-8000-000000000001', 'lease-test-owner', 'owner');
INSERT INTO app.workspaces (id, tenant_id, created_by_subject, repository_url) VALUES
  ('c2000000-0000-4000-8000-000000000002',
   'c1000000-0000-4000-8000-000000000001',
   'lease-test-owner', 'https://github.com/example/lease-test');
INSERT INTO app.agent_orchestrations (
  id, tenant_id, workspace_id, requested_by_subject, status, max_concurrency, plan_version
) VALUES (
  'c3000000-0000-4000-8000-000000000003',
  'c1000000-0000-4000-8000-000000000001',
  'c2000000-0000-4000-8000-000000000002',
  'lease-test-owner', 'running', 1, 'lease-test-v1'
);

INSERT INTO app.agent_tasks (
  id, tenant_id, workspace_id, orchestration_id, role, objective,
  acceptance_criteria, status, attempt_count, max_attempts, retryable,
  idempotency_key, model_policy, lease_owner, lease_token, lease_expires_at
) VALUES (
  'c4000000-0000-4000-8000-000000000004',
  'c1000000-0000-4000-8000-000000000001',
  'c2000000-0000-4000-8000-000000000002',
  'c3000000-0000-4000-8000-000000000003',
  'developer', 'Complete a fenced task.', '[]', 'running', 1, 2, true,
  'lease-test-running',
  '{"requiredCapabilities":["text"],"billingClass":"free-only","privacyClass":"project-confidential"}',
  'worker-test', 'c5000000-0000-4000-8000-000000000005', now() + interval '1 minute'
);

UPDATE app.agent_tasks
SET status = 'succeeded', lease_owner = NULL, lease_token = NULL,
    lease_expires_at = NULL, completed_at = now()
WHERE id = 'c4000000-0000-4000-8000-000000000004';

DO $$
BEGIN
  BEGIN
    INSERT INTO app.agent_tasks (
      id, tenant_id, workspace_id, orchestration_id, role, objective,
      acceptance_criteria, status, attempt_count, max_attempts, retryable,
      idempotency_key, model_policy, lease_owner, lease_token, lease_expires_at
    ) VALUES (
      'c6000000-0000-4000-8000-000000000006',
      'c1000000-0000-4000-8000-000000000001',
      'c2000000-0000-4000-8000-000000000002',
      'c3000000-0000-4000-8000-000000000003',
      'developer', 'Reject a lease on queued work.', '[]', 'queued', 0, 2, true,
      'lease-test-invalid-queued',
      '{"requiredCapabilities":["text"],"billingClass":"free-only","privacyClass":"project-confidential"}',
      'worker-test', 'c7000000-0000-4000-8000-000000000007', now() + interval '1 minute'
    );
    RAISE EXCEPTION 'queued task unexpectedly accepted a lease';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO app.agent_tasks (
      id, tenant_id, workspace_id, orchestration_id, role, objective,
      acceptance_criteria, status, attempt_count, max_attempts, retryable,
      idempotency_key, model_policy
    ) VALUES (
      'c8000000-0000-4000-8000-000000000008',
      'c1000000-0000-4000-8000-000000000001',
      'c2000000-0000-4000-8000-000000000002',
      'c3000000-0000-4000-8000-000000000003',
      'developer', 'Reject a running task without a lease.', '[]', 'running', 1, 2, true,
      'lease-test-invalid-running',
      '{"requiredCapabilities":["text"],"billingClass":"free-only","privacyClass":"project-confidential"}'
    );
    RAISE EXCEPTION 'running task without a lease unexpectedly accepted';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END $$;

ROLLBACK;
