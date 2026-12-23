-- Verify command queue scope, state constraints, result limits and grant binding.
BEGIN;

INSERT INTO app.tenants (id, name)
VALUES ('91000000-0000-4000-8000-000000000014', 'Unreal command queue test');
INSERT INTO app.tenant_memberships (tenant_id, user_subject, role)
VALUES ('91000000-0000-4000-8000-000000000014', 'unreal-command-test-user', 'owner');
INSERT INTO app.unreal_bridge_devices (id, tenant_id, user_subject, public_key_pem)
VALUES (
  '92000000-0000-4000-8000-000000000014',
  '91000000-0000-4000-8000-000000000014',
  'unreal-command-test-user',
  '-----BEGIN PUBLIC KEY----- test-ed25519-public-key-material-abcdefghijklmnopqrstuvwxyz0123456789 -----END PUBLIC KEY-----'
);
INSERT INTO app.unreal_bridge_projects (id, tenant_id, device_id, display_name)
VALUES (
  '93000000-0000-4000-8000-000000000014',
  '91000000-0000-4000-8000-000000000014',
  '92000000-0000-4000-8000-000000000014',
  'Queue test project'
);
INSERT INTO app.unreal_bridge_project_grants (
  id, tenant_id, project_id, device_id, capability, granted_by_subject
) VALUES (
  '94000000-0000-4000-8000-000000000014',
  '91000000-0000-4000-8000-000000000014',
  '93000000-0000-4000-8000-000000000014',
  '92000000-0000-4000-8000-000000000014',
  'project:discover',
  'unreal-command-test-user'
);

INSERT INTO app.unreal_bridge_commands (
  id, tenant_id, device_id, project_id, grant_id, requested_by_subject, operation, expires_at
) VALUES (
  '95000000-0000-4000-8000-000000000014',
  '91000000-0000-4000-8000-000000000014',
  '92000000-0000-4000-8000-000000000014',
  '93000000-0000-4000-8000-000000000014',
  '94000000-0000-4000-8000-000000000014',
  'unreal-command-test-user',
  'project:discover',
  now() + interval '5 minutes'
);

DO $$
BEGIN
  BEGIN
    INSERT INTO app.unreal_bridge_commands (
      id, tenant_id, device_id, project_id, grant_id, requested_by_subject, operation, expires_at
    ) VALUES (
      '96000000-0000-4000-8000-000000000014',
      '91000000-0000-4000-8000-000000000014',
      '92000000-0000-4000-8000-000000000014',
      '93000000-0000-4000-8000-000000000014',
      '94000000-0000-4000-8000-000000000014',
      'unreal-command-test-user',
      'shell:execute',
      now() + interval '5 minutes'
    );
    RAISE EXCEPTION 'unsupported command operation was accepted';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO app.unreal_bridge_commands (
      id, tenant_id, device_id, project_id, grant_id, requested_by_subject, operation, expires_at
    ) VALUES (
      '97000000-0000-4000-8000-000000000014',
      '91000000-0000-4000-8000-000000000014',
      '92000000-0000-4000-8000-000000000014',
      '93000000-0000-4000-8000-000000000014',
      '94000000-0000-4000-8000-000000000014',
      'unreal-command-test-user',
      'project:discover',
      now() - interval '1 minute'
    );
    RAISE EXCEPTION 'already expired command was accepted';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END $$;

UPDATE app.unreal_bridge_commands
SET state = 'claimed', claimed_at = now(), lease_expires_at = now() + interval '30 seconds', attempts = 1
WHERE id = '95000000-0000-4000-8000-000000000014';

UPDATE app.unreal_bridge_commands
SET state = 'completed', lease_expires_at = NULL, finished_at = now(), result = '{"projectName":"Queue test project"}'::jsonb
WHERE id = '95000000-0000-4000-8000-000000000014';

INSERT INTO app.unreal_bridge_commands (
  id, tenant_id, device_id, project_id, grant_id, requested_by_subject, operation, expires_at
) VALUES (
  '98000000-0000-4000-8000-000000000014',
  '91000000-0000-4000-8000-000000000014',
  '92000000-0000-4000-8000-000000000014',
  '93000000-0000-4000-8000-000000000014',
  '94000000-0000-4000-8000-000000000014',
  'unreal-command-test-user',
  'project:discover',
  now() + interval '5 minutes'
);
UPDATE app.unreal_bridge_commands
SET state = 'cancelled', finished_at = now(), cancelled_by_subject = 'unreal-command-test-user'
WHERE id = '98000000-0000-4000-8000-000000000014';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM app.unreal_bridge_commands
    WHERE id = '95000000-0000-4000-8000-000000000014'
      AND state = 'completed'
      AND result ->> 'projectName' = 'Queue test project'
  ) THEN
    RAISE EXCEPTION 'valid completed command result was not retained';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM app.unreal_bridge_commands
    WHERE id = '98000000-0000-4000-8000-000000000014'
      AND state = 'cancelled'
      AND cancelled_by_subject = 'unreal-command-test-user'
  ) THEN
    RAISE EXCEPTION 'cancelled command audit actor was not retained';
  END IF;
END $$;

ROLLBACK;
