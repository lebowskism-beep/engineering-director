-- Integration contract for 0001_application_foundation.sql.
-- Runs inside an isolated CI database and rolls back all fixtures.

BEGIN;

DO $$
DECLARE
  tenant_a uuid := '10000000-0000-4000-8000-000000000001';
  tenant_b uuid := '20000000-0000-4000-8000-000000000002';
  user_a text := 'managed-auth-subject-a';
  user_b text := 'managed-auth-subject-b';
  workspace_a uuid := '30000000-0000-4000-8000-000000000003';
  workspace_b uuid := '40000000-0000-4000-8000-000000000004';
  workspace_c uuid := '40000000-0000-4000-8000-00000000000c';
  session_a uuid := '50000000-0000-4000-8000-000000000005';
  session_c uuid := '50000000-0000-4000-8000-00000000000d';
  approval_a uuid := '60000000-0000-4000-8000-000000000006';
  approval_c uuid := '60000000-0000-4000-8000-00000000000e';
  operation_a uuid := '70000000-0000-4000-8000-000000000007';
  rows_inserted integer;
BEGIN
  INSERT INTO app.tenants (id, name) VALUES
    (tenant_a, 'Tenant A'),
    (tenant_b, 'Tenant B');

  INSERT INTO app.tenant_memberships (tenant_id, user_subject, role) VALUES
    (tenant_a, user_a, 'owner'),
    (tenant_b, user_b, 'owner');

  -- Tenant bootstrap reservations are idempotent per verified user and request key.
  INSERT INTO app.tenant_creation_requests
    (user_subject, request_key, payload_hash)
  VALUES (user_a, 'bootstrap-request-a', repeat('f', 64));

  UPDATE app.tenant_creation_requests
  SET tenant_id = tenant_a, status = 'completed'
  WHERE user_subject = user_a AND request_key = 'bootstrap-request-a';

  BEGIN
    INSERT INTO app.tenant_creation_requests
      (user_subject, request_key, payload_hash)
    VALUES (user_a, 'bootstrap-request-a', repeat('e', 64));
    RAISE EXCEPTION 'duplicate tenant bootstrap key unexpectedly accepted';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO app.tenant_creation_requests
      (user_subject, request_key, payload_hash, tenant_id, status)
    VALUES (user_a, 'cross-tenant-bootstrap', repeat('d', 64), tenant_b, 'completed');
    RAISE EXCEPTION 'tenant bootstrap request accepted another user tenant';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  INSERT INTO app.workspaces (id, tenant_id, created_by_subject, repository_url)
  VALUES
    (workspace_a, tenant_a, user_a, 'https://github.com/example/a'),
    (workspace_b, tenant_b, user_b, 'https://github.com/example/b'),
    (workspace_c, tenant_a, user_a, 'https://github.com/example/c');

  -- Workspace creation reservations bind an idempotency key to one workspace.
  INSERT INTO app.workspace_creation_requests
    (tenant_id, user_subject, request_key, payload_hash)
  VALUES (tenant_a, user_a, 'workspace-create-a', repeat('a', 64));

  UPDATE app.workspace_creation_requests
  SET workspace_id = workspace_a, status = 'completed'
  WHERE tenant_id = tenant_a
    AND user_subject = user_a
    AND request_key = 'workspace-create-a';

  BEGIN
    INSERT INTO app.workspace_creation_requests
      (tenant_id, user_subject, request_key, payload_hash)
    VALUES (tenant_a, user_a, 'workspace-create-a', repeat('b', 64));
    RAISE EXCEPTION 'duplicate workspace creation key unexpectedly accepted';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO app.workspace_creation_requests
      (tenant_id, user_subject, request_key, payload_hash, workspace_id, status)
    VALUES (tenant_a, user_a, 'cross-tenant-workspace', repeat('c', 64), workspace_b, 'completed');
    RAISE EXCEPTION 'workspace creation request accepted another tenant workspace';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  INSERT INTO app.agent_sessions
    (id, tenant_id, workspace_id, eve_session_id, created_by_subject, tenant_principal_id)
  VALUES
    (session_a, tenant_a, workspace_a, 'eve-session-a', user_a, 'tenant-a:user-a'),
    (session_c, tenant_a, workspace_c, 'eve-session-c', user_a, 'tenant-a:user-a');

  INSERT INTO app.approvals
    (id, tenant_id, workspace_id, approval_key, action_hash, requested_by_subject, decision, expires_at)
  VALUES
    (approval_a, tenant_a, workspace_a, 'approval-a', repeat('a', 64), user_a, 'pending', now() + interval '5 minutes'),
    (approval_c, tenant_a, workspace_c, 'approval-c', repeat('a', 64), user_a, 'pending', now() + interval '5 minutes');

  INSERT INTO app.operations
    (id, tenant_id, workspace_id, session_id, initiated_by_subject, operation_key, payload_hash, kind, approval_id)
  VALUES
    (operation_a, tenant_a, workspace_a, session_a, user_a, 'operation-a', repeat('b', 64), 'test', approval_a);

  UPDATE app.workspaces
  SET active_operation_id = operation_a,
      lease_expires_at = now() + interval '1 minute',
      next_fencing_token = next_fencing_token + 1
  WHERE tenant_id = tenant_a AND id = workspace_a;

  INSERT INTO app.quota_reservations
    (id, tenant_id, user_subject, operation_id, resource_class, amount)
  VALUES
    ('80000000-0000-4000-8000-000000000008', tenant_a, user_a, operation_a, 'sandbox_seconds', 10);

  INSERT INTO app.audit_events
    (tenant_id, actor_subject, session_id, workspace_id, operation_id, event_type)
  VALUES
    (tenant_a, user_a, session_a, workspace_a, operation_a, 'test.operation.created');

  -- The same logical operation key cannot be created twice in one workspace.
  BEGIN
    INSERT INTO app.operations
      (id, tenant_id, workspace_id, initiated_by_subject, operation_key, payload_hash, kind)
    VALUES
      ('90000000-0000-4000-8000-000000000009', tenant_a, workspace_a, user_a, 'operation-a', repeat('b', 64), 'test');
    RAISE EXCEPTION 'duplicate operation key unexpectedly accepted';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  -- A tenant A operation cannot point at tenant B's workspace.
  BEGIN
    INSERT INTO app.operations
      (id, tenant_id, workspace_id, initiated_by_subject, operation_key, payload_hash, kind)
    VALUES
      ('a0000000-0000-4000-8000-00000000000a', tenant_a, workspace_b, user_a, 'cross-tenant', repeat('c', 64), 'test');
    RAISE EXCEPTION 'cross-tenant workspace reference unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  -- A session from another workspace in the same tenant cannot be reused.
  BEGIN
    INSERT INTO app.operations
      (id, tenant_id, workspace_id, session_id, initiated_by_subject, operation_key, payload_hash, kind)
    VALUES
      ('c0000000-0000-4000-8000-00000000000c', tenant_a, workspace_a, session_c, user_a, 'wrong-session-workspace', repeat('d', 64), 'test');
    RAISE EXCEPTION 'cross-workspace session reference unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  -- An approval from another workspace in the same tenant cannot authorize work.
  BEGIN
    INSERT INTO app.operations
      (id, tenant_id, workspace_id, session_id, initiated_by_subject, operation_key, payload_hash, kind, approval_id)
    VALUES
      ('d0000000-0000-4000-8000-00000000000d', tenant_a, workspace_a, session_a, user_a, 'wrong-approval-workspace', repeat('e', 64), 'test', approval_c);
    RAISE EXCEPTION 'cross-workspace approval reference unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  -- A tenant A membership cannot be used to create a tenant B workspace.
  BEGIN
    INSERT INTO app.workspaces (id, tenant_id, created_by_subject, repository_url)
    VALUES
      ('b0000000-0000-4000-8000-00000000000b', tenant_b, user_a, 'https://github.com/example/forbidden');
    RAISE EXCEPTION 'cross-tenant creator unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  UPDATE app.operations
  SET status = 'succeeded', started_at = now(), completed_at = now()
  WHERE tenant_id = tenant_a AND id = operation_a;

  UPDATE app.workspaces
  SET active_operation_id = NULL, lease_expires_at = NULL, revision = revision + 1
  WHERE tenant_id = tenant_a AND id = workspace_a;

  UPDATE app.quota_reservations
  SET status = 'consumed', finalized_at = now()
  WHERE tenant_id = tenant_a AND operation_id = operation_a;

  SELECT count(*) INTO rows_inserted
  FROM app.schema_migrations
  WHERE migration_id = '0001_application_foundation';
  IF rows_inserted <> 1 THEN
    RAISE EXCEPTION 'initial migration record missing or duplicated';
  END IF;
END $$;

ROLLBACK;
