-- Verify the per-process combined output byte quota.
-- Fixtures and attempted writes are rolled back.

BEGIN;

INSERT INTO app.tenants (id, name)
VALUES ('91000000-0000-4000-8000-000000000007', 'Sprites output quota test')
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.tenant_memberships (tenant_id, user_subject, role)
VALUES ('91000000-0000-4000-8000-000000000007', 'sprites-quota-test-user', 'owner')
ON CONFLICT (tenant_id, user_subject) DO NOTHING;

INSERT INTO app.workspaces (id, tenant_id, created_by_subject, repository_url)
VALUES (
  '92000000-0000-4000-8000-000000000007',
  '91000000-0000-4000-8000-000000000007',
  'sprites-quota-test-user',
  'https://github.com/example/sprites-quota-test'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.agent_sessions (
  id, tenant_id, workspace_id, eve_session_id,
  created_by_subject, tenant_principal_id
) VALUES (
  '93000000-0000-4000-8000-000000000007',
  '91000000-0000-4000-8000-000000000007',
  '92000000-0000-4000-8000-000000000007',
  'sprites-quota-test-session',
  'sprites-quota-test-user',
  '91000000-0000-4000-8000-000000000007:sprites-quota-test-user'
)
ON CONFLICT (tenant_id, eve_session_id) DO NOTHING;

INSERT INTO app.sprites_exec_processes (
  id, tenant_id, eve_session_id, provider_process_id,
  sprite_id, sprite_name, external_group_id
) VALUES (
  '94000000-0000-4000-8000-000000000007',
  '91000000-0000-4000-8000-000000000007',
  'sprites-quota-test-session',
  '95000000-0000-4000-8000-000000000007',
  'sprite-quota-test',
  'ed-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'engineering-director:quota-test'
);

INSERT INTO app.sprites_exec_output_chunks (
  tenant_id, eve_session_id, provider_process_id,
  chunk_sequence, start_offset, end_offset, channel, chunk_bytes
) VALUES (
  '91000000-0000-4000-8000-000000000007',
  'sprites-quota-test-session',
  '95000000-0000-4000-8000-000000000007',
  16777215, 16777215, 16777216, 'stdout', decode('41', 'hex')
);

DO $$
BEGIN
  BEGIN
    INSERT INTO app.sprites_exec_output_chunks (
      tenant_id, eve_session_id, provider_process_id,
      chunk_sequence, start_offset, end_offset, channel, chunk_bytes
    ) VALUES (
      '91000000-0000-4000-8000-000000000007',
      'sprites-quota-test-session',
      '95000000-0000-4000-8000-000000000007',
      16777216, 16777216, 16777217, 'stderr', decode('42', 'hex')
    );
    RAISE EXCEPTION 'Expected per-process output quota to be enforced';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  IF NOT EXISTS (
    SELECT 1 FROM app.schema_migrations
    WHERE migration_id = '0007_sprites_exec_output_quota'
  ) THEN
    RAISE EXCEPTION 'Sprites output quota migration was not recorded';
  END IF;
END;
$$;

ROLLBACK;
