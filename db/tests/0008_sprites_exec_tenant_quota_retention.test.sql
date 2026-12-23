-- Verify tenant-wide output quota accounting and seven-day lazy retention.
-- Fixtures and attempted writes are rolled back.

BEGIN;

INSERT INTO app.tenants (id, name)
VALUES ('91000000-0000-4000-8000-000000000008', 'Sprites tenant quota test')
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.tenant_memberships (tenant_id, user_subject, role)
VALUES ('91000000-0000-4000-8000-000000000008', 'sprites-tenant-quota-user', 'owner')
ON CONFLICT (tenant_id, user_subject) DO NOTHING;

INSERT INTO app.workspaces (id, tenant_id, created_by_subject, repository_url)
VALUES (
  '92000000-0000-4000-8000-000000000008',
  '91000000-0000-4000-8000-000000000008',
  'sprites-tenant-quota-user',
  'https://github.com/example/sprites-tenant-quota-test'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO app.agent_sessions (
  id, tenant_id, workspace_id, eve_session_id,
  created_by_subject, tenant_principal_id
) VALUES (
  '93000000-0000-4000-8000-000000000008',
  '91000000-0000-4000-8000-000000000008',
  '92000000-0000-4000-8000-000000000008',
  'sprites-tenant-quota-session',
  'sprites-tenant-quota-user',
  '91000000-0000-4000-8000-000000000008:sprites-tenant-quota-user'
)
ON CONFLICT (tenant_id, eve_session_id) DO NOTHING;

INSERT INTO app.sprites_exec_processes (
  id, tenant_id, eve_session_id, provider_process_id,
  sprite_id, sprite_name, external_group_id
) VALUES (
  '94000000-0000-4000-8000-000000000008',
  '91000000-0000-4000-8000-000000000008',
  'sprites-tenant-quota-session',
  '95000000-0000-4000-8000-000000000008',
  'sprite-tenant-quota-test',
  'ed-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'engineering-director:tenant-quota-test'
);

-- Seed more than one prune batch, then expire all rows together.
-- This verifies that the insert trigger drains multiple bounded batches.
INSERT INTO app.sprites_exec_output_chunks (
  tenant_id, eve_session_id, provider_process_id,
  chunk_sequence, start_offset, end_offset, channel, chunk_bytes
)
SELECT
  '91000000-0000-4000-8000-000000000008',
  'sprites-tenant-quota-session',
  '95000000-0000-4000-8000-000000000008',
  sequence, sequence, sequence + 1, 'stdout', decode('41', 'hex')
FROM generate_series(0, 1000) AS generated(sequence);

UPDATE app.sprites_exec_output_chunks
SET expires_at = now() - interval '1 second'
WHERE tenant_id = '91000000-0000-4000-8000-000000000008';

INSERT INTO app.sprites_exec_output_chunks (
  tenant_id, eve_session_id, provider_process_id,
  chunk_sequence, start_offset, end_offset, channel, chunk_bytes
) VALUES (
  '91000000-0000-4000-8000-000000000008',
  'sprites-tenant-quota-session',
  '95000000-0000-4000-8000-000000000008',
  1001, 1001, 1002, 'stderr', decode('42', 'hex')
);

DO $$
DECLARE
  current_usage bigint;
  remaining_chunks integer;
  constraint_name text;
BEGIN
  SELECT bytes_used INTO current_usage
  FROM app.sprites_exec_output_usage
  WHERE tenant_id = '91000000-0000-4000-8000-000000000008';

  SELECT count(*) INTO remaining_chunks
  FROM app.sprites_exec_output_chunks
  WHERE tenant_id = '91000000-0000-4000-8000-000000000008';

  IF current_usage <> 1 OR remaining_chunks <> 1 THEN
    RAISE EXCEPTION 'Expired output was not pruned and quota released (usage %, chunks %)',
      current_usage, remaining_chunks;
  END IF;

  -- Existing tenants may exceed the new cap at migration time. Preserve their
  -- existing output, but reject any new bytes until retention brings usage down.
  UPDATE app.sprites_exec_output_usage
  SET bytes_used = 268435457
  WHERE tenant_id = '91000000-0000-4000-8000-000000000008';

  BEGIN
    INSERT INTO app.sprites_exec_output_chunks (
      tenant_id, eve_session_id, provider_process_id,
      chunk_sequence, start_offset, end_offset, channel, chunk_bytes
    ) VALUES (
      '91000000-0000-4000-8000-000000000008',
      'sprites-tenant-quota-session',
      '95000000-0000-4000-8000-000000000008',
      2, 2, 3, 'stdout', decode('43', 'hex')
    );
    RAISE EXCEPTION 'Expected tenant output quota to reject the insert';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS constraint_name = CONSTRAINT_NAME;
    IF constraint_name <> 'sprites_exec_output_tenant_quota' THEN
      RAISE EXCEPTION 'Unexpected constraint rejected tenant output: %', constraint_name;
    END IF;
  END;

  BEGIN
    PERFORM app.prune_expired_sprites_exec_output_chunks(
      '91000000-0000-4000-8000-000000000008', NULL
    );
    RAISE EXCEPTION 'Expected NULL prune limit to be rejected';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;

  BEGIN
    PERFORM app.prune_expired_sprites_exec_output_chunks(
      '91000000-0000-4000-8000-000000000008', 10001
    );
    RAISE EXCEPTION 'Expected oversized prune limit to be rejected';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;

  IF NOT EXISTS (
    SELECT 1 FROM app.schema_migrations
    WHERE migration_id = '0008_sprites_exec_tenant_quota_retention'
  ) THEN
    RAISE EXCEPTION 'Sprites tenant quota/retention migration was not recorded';
  END IF;
END;
$$;

ROLLBACK;
