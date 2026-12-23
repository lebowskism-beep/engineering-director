-- Verify Eve call identity uniqueness and payload digest constraints.
-- Fixtures and all attempted writes are rolled back.

BEGIN;

INSERT INTO app.tenants (id, name)
VALUES ('91000000-0000-4000-8000-000000000006', 'Sprites invocation identity test')
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.tenant_memberships (tenant_id, user_subject, role)
VALUES ('91000000-0000-4000-8000-000000000006', 'sprites-call-test-user', 'owner')
ON CONFLICT (tenant_id, user_subject) DO NOTHING;

INSERT INTO app.workspaces (id, tenant_id, created_by_subject, repository_url)
VALUES (
  '92000000-0000-4000-8000-000000000006',
  '91000000-0000-4000-8000-000000000006',
  'sprites-call-test-user',
  'https://github.com/example/sprites-call-test'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.agent_sessions (
  id, tenant_id, workspace_id, eve_session_id,
  created_by_subject, tenant_principal_id
) VALUES (
  '93000000-0000-4000-8000-000000000006',
  '91000000-0000-4000-8000-000000000006',
  '92000000-0000-4000-8000-000000000006',
  'sprites-call-test-session',
  'sprites-call-test-user',
  '91000000-0000-4000-8000-000000000006:sprites-call-test-user'
)
ON CONFLICT (tenant_id, eve_session_id) DO NOTHING;

INSERT INTO app.sprites_exec_processes (
  id, tenant_id, eve_session_id, provider_process_id,
  sprite_id, sprite_name, external_group_id, eve_call_id, payload_hash
) VALUES (
  '94000000-0000-4000-8000-000000000006',
  '91000000-0000-4000-8000-000000000006',
  'sprites-call-test-session',
  '95000000-0000-4000-8000-000000000006',
  'sprite-call-test',
  'ed-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'engineering-director:call-test',
  'call_stable_123',
  repeat('a', 64)
);

DO $$
BEGIN
  BEGIN
    INSERT INTO app.sprites_exec_processes (
      id, tenant_id, eve_session_id, provider_process_id,
      sprite_id, sprite_name, external_group_id, eve_call_id, payload_hash
    ) VALUES (
      '94000000-0000-4000-8000-000000000007',
      '91000000-0000-4000-8000-000000000006',
      'sprites-call-test-session',
      '95000000-0000-4000-8000-000000000007',
      'sprite-call-test',
      'ed-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      'engineering-director:call-test',
      'call_stable_123',
      repeat('b', 64)
    );
    RAISE EXCEPTION 'Expected duplicate tenant/session/Eve call ID to be rejected';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO app.sprites_exec_processes (
      id, tenant_id, eve_session_id, provider_process_id,
      sprite_id, sprite_name, external_group_id, eve_call_id
    ) VALUES (
      '94000000-0000-4000-8000-000000000008',
      '91000000-0000-4000-8000-000000000006',
      'sprites-call-test-session',
      '95000000-0000-4000-8000-000000000008',
      'sprite-call-test',
      'ed-cccccccccccccccccccccccccccccccccccccccc',
      'engineering-director:call-test',
      'call_without_hash'
    );
    RAISE EXCEPTION 'Expected Eve call ID and payload hash to be paired';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO app.sprites_exec_processes (
      id, tenant_id, eve_session_id, provider_process_id,
      sprite_id, sprite_name, external_group_id, eve_call_id, payload_hash
    ) VALUES (
      '94000000-0000-4000-8000-000000000009',
      '91000000-0000-4000-8000-000000000006',
      'sprites-call-test-session',
      '95000000-0000-4000-8000-000000000009',
      'sprite-call-test',
      'ed-dddddddddddddddddddddddddddddddddddddddd',
      'engineering-director:call-test',
      'call_bad_hash',
      'bad'
    );
    RAISE EXCEPTION 'Expected malformed payload digest to be rejected';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  IF NOT EXISTS (
    SELECT 1 FROM app.schema_migrations
    WHERE migration_id = '0006_sprites_exec_invocation_identity'
  ) THEN
    RAISE EXCEPTION 'Sprites invocation identity migration was not recorded';
  END IF;
END;
$$;

ROLLBACK;
