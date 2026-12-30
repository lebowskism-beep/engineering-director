-- Integration contract for 0003_workspace_snapshots.sql.
-- Runs inside an isolated CI database and rolls back all fixtures.

BEGIN;

DO $$
DECLARE
  tenant_a uuid := '11000000-0000-4000-8000-000000000001';
  tenant_b uuid := '22000000-0000-4000-8000-000000000002';
  user_a text := 'snapshot-user-a';
  user_b text := 'snapshot-user-b';
  workspace_a uuid := '33000000-0000-4000-8000-000000000003';
  workspace_b uuid := '44000000-0000-4000-8000-000000000004';
  session_a uuid := '55000000-0000-4000-8000-000000000005';
  operation_a uuid := '66000000-0000-4000-8000-000000000006';
  operation_b uuid := '66000000-0000-4000-8000-00000000000b';
  snapshot_a uuid := '77000000-0000-4000-8000-000000000007';
  archive_hash text := repeat('a', 64);
  manifest_hash text := repeat('b', 64);
BEGIN
  INSERT INTO app.tenants (id, name) VALUES
    (tenant_a, 'Snapshot tenant A'),
    (tenant_b, 'Snapshot tenant B');

  INSERT INTO app.tenant_memberships (tenant_id, user_subject, role) VALUES
    (tenant_a, user_a, 'owner'),
    (tenant_b, user_b, 'owner');

  INSERT INTO app.workspaces (id, tenant_id, created_by_subject, repository_url) VALUES
    (workspace_a, tenant_a, user_a, 'https://github.com/example/snapshot-a'),
    (workspace_b, tenant_b, user_b, 'https://github.com/example/snapshot-b');

  INSERT INTO app.agent_sessions
    (id, tenant_id, workspace_id, eve_session_id, created_by_subject, tenant_principal_id)
  VALUES
    (session_a, tenant_a, workspace_a, 'snapshot-session-a', user_a, tenant_a::text || ':' || user_a);

  INSERT INTO app.operations
    (id, tenant_id, workspace_id, session_id, initiated_by_subject, operation_key, payload_hash, kind)
  VALUES
    (operation_a, tenant_a, workspace_a, session_a, user_a, 'snapshot-create-a', repeat('c', 64), 'workspace_snapshot'),
    (operation_b, tenant_a, workspace_a, session_a, user_a, 'snapshot-create-b', repeat('d', 64), 'workspace_snapshot');

  INSERT INTO app.workspace_snapshots (
    id, tenant_id, workspace_id, operation_id, created_by_subject,
    workspace_revision, source_commit, bucket_name, object_key,
    archive_sha256, manifest_sha256, byte_count, file_count
  ) VALUES (
    snapshot_a, tenant_a, workspace_a, operation_a, user_a,
    7, repeat('d', 40), 'engineering-workspaces',
    'tenants/' || tenant_a::text || '/workspaces/' || workspace_a::text || '/snapshots/' || archive_hash || '.snapshot.gz',
    archive_hash, manifest_hash, 1024, 3
  );

  UPDATE app.workspace_snapshots
  SET status = 'committed', committed_at = now(), updated_at = now()
  WHERE tenant_id = tenant_a AND id = snapshot_a;

  UPDATE app.workspaces
  SET last_checkpoint_id = snapshot_a
  WHERE tenant_id = tenant_a AND id = workspace_a;

  IF NOT EXISTS (
    SELECT 1 FROM app.workspaces
    WHERE tenant_id = tenant_a AND id = workspace_a
      AND last_checkpoint_id = snapshot_a
  ) THEN
    RAISE EXCEPTION 'workspace checkpoint did not reference the committed snapshot';
  END IF;

  -- A snapshot cannot attach to a workspace from another tenant.
  BEGIN
    INSERT INTO app.workspace_snapshots (
      id, tenant_id, workspace_id, operation_id, created_by_subject,
      workspace_revision, bucket_name, object_key, archive_sha256,
      manifest_sha256, byte_count, file_count
    ) VALUES (
      '88000000-0000-4000-8000-000000000008', tenant_a, workspace_b,
      operation_b, user_a, 8, 'engineering-workspaces',
      'tenants/' || tenant_a::text || '/workspaces/' || workspace_b::text || '/snapshots/' || repeat('e', 64) || '.snapshot.gz',
      repeat('e', 64), repeat('f', 64), 512, 1
    );
    RAISE EXCEPTION 'cross-tenant snapshot unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  -- The operation ledger is idempotent: one snapshot record per operation.
  BEGIN
    INSERT INTO app.workspace_snapshots (
      id, tenant_id, workspace_id, operation_id, created_by_subject,
      workspace_revision, bucket_name, object_key, archive_sha256,
      manifest_sha256, byte_count, file_count
    ) VALUES (
      '99000000-0000-4000-8000-000000000009', tenant_a, workspace_a,
      operation_a, user_a, 7, 'engineering-workspaces',
      'tenants/' || tenant_a::text || '/workspaces/' || workspace_a::text || '/snapshots/' || repeat('9', 64) || '.snapshot.gz',
      repeat('9', 64), repeat('8', 64), 512, 1
    );
    RAISE EXCEPTION 'duplicate operation snapshot unexpectedly accepted';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  -- A committed snapshot must have a commit timestamp.
  BEGIN
    INSERT INTO app.workspace_snapshots (
      id, tenant_id, workspace_id, operation_id, created_by_subject,
      workspace_revision, bucket_name, object_key, archive_sha256,
      manifest_sha256, byte_count, file_count, status
    ) VALUES (
      'aa000000-0000-4000-8000-00000000000a', tenant_a, workspace_a,
      operation_b, user_a, 9, 'engineering-workspaces',
      'tenants/' || tenant_a::text || '/workspaces/' || workspace_a::text || '/snapshots/' || repeat('7', 64) || '.snapshot.gz',
      repeat('7', 64), repeat('6', 64), 512, 1, 'committed'
    );
    RAISE EXCEPTION 'committed snapshot without timestamp unexpectedly accepted';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END $$;

ROLLBACK;
