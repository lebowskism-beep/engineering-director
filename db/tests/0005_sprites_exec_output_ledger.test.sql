-- Verify the binary-safe Sprites output ledger constraints and tenant binding.
-- All fixtures and attempted writes are rolled back.

BEGIN;

INSERT INTO app.tenants (id, name)
VALUES ('91000000-0000-4000-8000-000000000005', 'Sprites output ledger test')
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.tenant_memberships (tenant_id, user_subject, role)
VALUES ('91000000-0000-4000-8000-000000000005', 'sprites-output-test-user', 'owner')
ON CONFLICT (tenant_id, user_subject) DO NOTHING;

INSERT INTO app.workspaces (id, tenant_id, created_by_subject, repository_url)
VALUES (
  '92000000-0000-4000-8000-000000000005',
  '91000000-0000-4000-8000-000000000005',
  'sprites-output-test-user',
  'https://github.com/example/sprites-output-test'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.agent_sessions (
  id, tenant_id, workspace_id, eve_session_id,
  created_by_subject, tenant_principal_id
) VALUES (
  '93000000-0000-4000-8000-000000000005',
  '91000000-0000-4000-8000-000000000005',
  '92000000-0000-4000-8000-000000000005',
  'sprites-output-test-session',
  'sprites-output-test-user',
  '91000000-0000-4000-8000-000000000005:sprites-output-test-user'
)
ON CONFLICT (tenant_id, eve_session_id) DO NOTHING;

INSERT INTO app.sprites_exec_processes (
  id, tenant_id, eve_session_id, provider_process_id,
  sprite_id, sprite_name, external_group_id, exec_session_id,
  lifecycle_state, attach_owner, attach_lease_expires_at
) VALUES (
  '94000000-0000-4000-8000-000000000005',
  '91000000-0000-4000-8000-000000000005',
  'sprites-output-test-session',
  '95000000-0000-4000-8000-000000000005',
  'sprite-output-test',
  'ed-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'engineering-director:output-test',
  'remote-output-test',
  'running',
  'output-test-worker',
  now() + interval '10 minutes'
);

INSERT INTO app.sprites_exec_output_chunks (
  tenant_id, eve_session_id, provider_process_id,
  chunk_sequence, start_offset, end_offset, channel, chunk_bytes
) VALUES
  (
    '91000000-0000-4000-8000-000000000005',
    'sprites-output-test-session',
    '95000000-0000-4000-8000-000000000005',
    0, 0, 3, 'stdout', decode('0041ff', 'hex')
  ),
  (
    '91000000-0000-4000-8000-000000000005',
    'sprites-output-test-session',
    '95000000-0000-4000-8000-000000000005',
    1, 3, 5, 'stderr', decode('c328', 'hex')
  );

DO $$
BEGIN
  IF (
    SELECT count(*) FROM app.sprites_exec_output_chunks
    WHERE tenant_id = '91000000-0000-4000-8000-000000000005'
      AND eve_session_id = 'sprites-output-test-session'
      AND provider_process_id = '95000000-0000-4000-8000-000000000005'
  ) <> 2 THEN
    RAISE EXCEPTION 'Expected both output chunks to be persisted';
  END IF;

  IF (
    SELECT encode(chunk_bytes, 'hex')
    FROM app.sprites_exec_output_chunks
    WHERE tenant_id = '91000000-0000-4000-8000-000000000005'
      AND eve_session_id = 'sprites-output-test-session'
      AND provider_process_id = '95000000-0000-4000-8000-000000000005'
      AND chunk_sequence = 0
  ) <> '0041ff' THEN
    RAISE EXCEPTION 'Binary stdout bytes were not preserved exactly';
  END IF;

  BEGIN
    INSERT INTO app.sprites_exec_output_chunks (
      tenant_id, eve_session_id, provider_process_id,
      chunk_sequence, start_offset, end_offset, channel, chunk_bytes
    ) VALUES (
      '91000000-0000-4000-8000-000000000005',
      'sprites-output-test-session',
      '95000000-0000-4000-8000-000000000005',
      2, 5, 8, 'stdout', decode('0102', 'hex')
    );
    RAISE EXCEPTION 'Expected offset/byte-length mismatch to be rejected';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO app.sprites_exec_output_chunks (
      tenant_id, eve_session_id, provider_process_id,
      chunk_sequence, start_offset, end_offset, channel, chunk_bytes
    ) VALUES (
      '91000000-0000-4000-8000-000000000005',
      'sprites-output-test-session',
      '95000000-0000-4000-8000-000000000005',
      0, 5, 7, 'stdout', decode('0102', 'hex')
    );
    RAISE EXCEPTION 'Expected duplicate chunk sequence to be rejected';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO app.sprites_exec_output_chunks (
      tenant_id, eve_session_id, provider_process_id,
      chunk_sequence, start_offset, end_offset, channel, chunk_bytes
    ) VALUES (
      '91000000-0000-4000-8000-000000000099',
      'sprites-output-test-session',
      '95000000-0000-4000-8000-000000000099',
      0, 0, 2, 'stdout', decode('0102', 'hex')
    );
    RAISE EXCEPTION 'Expected cross-tenant process reference to be rejected';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  IF NOT EXISTS (
    SELECT 1 FROM app.schema_migrations
    WHERE migration_id = '0005_sprites_exec_output_ledger'
  ) THEN
    RAISE EXCEPTION 'Output ledger migration was not recorded';
  END IF;
END;
$$;

ROLLBACK;
