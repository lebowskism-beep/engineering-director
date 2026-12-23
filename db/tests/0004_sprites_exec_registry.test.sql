-- Exercise the Sprites exec registry against a real PostgreSQL server.
-- Fixtures and all attempted writes are rolled back at the end.

BEGIN;

INSERT INTO app.tenants (id, name)
VALUES ('91000000-0000-4000-8000-000000000001', 'Sprites registry test')
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.tenant_memberships (tenant_id, user_subject, role)
VALUES ('91000000-0000-4000-8000-000000000001', 'sprites-registry-test-user', 'owner')
ON CONFLICT (tenant_id, user_subject) DO NOTHING;

INSERT INTO app.workspaces (
  id, tenant_id, created_by_subject, repository_url
) VALUES (
  '92000000-0000-4000-8000-000000000001',
  '91000000-0000-4000-8000-000000000001',
  'sprites-registry-test-user',
  'https://github.com/example/sprites-registry-test'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.agent_sessions (
  id, tenant_id, workspace_id, eve_session_id,
  created_by_subject, tenant_principal_id
) VALUES (
  '93000000-0000-4000-8000-000000000001',
  '91000000-0000-4000-8000-000000000001',
  '92000000-0000-4000-8000-000000000001',
  'sprites-registry-test-eve-session',
  'sprites-registry-test-user',
  '91000000-0000-4000-8000-000000000001:sprites-registry-test-user'
)
ON CONFLICT (tenant_id, eve_session_id) DO NOTHING;

INSERT INTO app.sprites_exec_processes (
  id, tenant_id, eve_session_id, provider_process_id,
  sprite_id, sprite_name, external_group_id, lifecycle_state
) VALUES (
  '94000000-0000-4000-8000-000000000001',
  '91000000-0000-4000-8000-000000000001',
  'sprites-registry-test-eve-session',
  '95000000-0000-4000-8000-000000000001',
  'sprite-registry-test',
  'ed-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'engineering-director:registry-test',
  'starting'
);

DO $$
BEGIN
  BEGIN
    INSERT INTO app.sprites_exec_processes (
      id, tenant_id, eve_session_id, provider_process_id,
      sprite_id, sprite_name, external_group_id
    ) VALUES (
      '94000000-0000-4000-8000-000000000002',
      '91000000-0000-4000-8000-000000000001',
      'sprites-registry-test-eve-session',
      '95000000-0000-4000-8000-000000000001',
      'sprite-registry-test',
      'ed-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      'engineering-director:registry-test'
    );
    RAISE EXCEPTION 'Expected tenant/session/provider idempotency constraint to reject duplicate process';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO app.sprites_exec_processes (
      id, tenant_id, eve_session_id, provider_process_id,
      sprite_id, sprite_name, external_group_id
    ) VALUES (
      '94000000-0000-4000-8000-000000000003',
      '91000000-0000-4000-8000-000000000099',
      'sprites-registry-test-eve-session',
      '95000000-0000-4000-8000-000000000003',
      'sprite-registry-test',
      'ed-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      'engineering-director:other-tenant'
    );
    RAISE EXCEPTION 'Expected composite tenant/session foreign key to reject cross-tenant process';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  BEGIN
    UPDATE app.sprites_exec_processes
    SET output_offset = -1
    WHERE id = '94000000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'Expected output offset constraint to reject negative offsets';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    UPDATE app.sprites_exec_processes
    SET lifecycle_state = 'running'
    WHERE id = '94000000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'Expected running state to require a remote exec session ID';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    UPDATE app.sprites_exec_processes
    SET lifecycle_state = 'exited',
        completed_at = now()
    WHERE id = '94000000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'Expected exited state to require an exit code';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO app.sprites_exec_processes (
      id, tenant_id, eve_session_id, provider_process_id,
      sprite_id, sprite_name, external_group_id, exec_session_id,
      lifecycle_state, attach_owner, attach_lease_expires_at
    ) VALUES (
      '94000000-0000-4000-8000-000000000004',
      '91000000-0000-4000-8000-000000000001',
      'sprites-registry-test-eve-session',
      '95000000-0000-4000-8000-000000000004',
      'sprite-registry-test',
      'ed-cccccccccccccccccccccccccccccccccccccccc',
      'engineering-director:registry-test',
      'duplicate-exec-session',
      'running',
      'worker-one',
      now() + interval '10 seconds'
    );
    INSERT INTO app.sprites_exec_processes (
      id, tenant_id, eve_session_id, provider_process_id,
      sprite_id, sprite_name, external_group_id, exec_session_id,
      lifecycle_state
    ) VALUES (
      '94000000-0000-4000-8000-000000000005',
      '91000000-0000-4000-8000-000000000001',
      'sprites-registry-test-eve-session',
      '95000000-0000-4000-8000-000000000005',
      'sprite-registry-test',
      'ed-dddddddddddddddddddddddddddddddddddddddd',
      'engineering-director:registry-test',
      'duplicate-exec-session',
      'running'
    );
    RAISE EXCEPTION 'Expected tenant/exec-session uniqueness constraint to reject duplicate remote session';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  IF NOT EXISTS (
    SELECT 1 FROM app.schema_migrations
    WHERE migration_id = '0004_sprites_exec_registry'
  ) THEN
    RAISE EXCEPTION 'Sprites exec registry migration was not recorded';
  END IF;
END;
$$;

ROLLBACK;
