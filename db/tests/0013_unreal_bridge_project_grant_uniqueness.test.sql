-- Verify that only one active grant exists for a project/device/capability tuple.
BEGIN;

INSERT INTO app.tenants (id, name)
VALUES ('91000000-0000-4000-8000-000000000013', 'Unreal grant uniqueness test');
INSERT INTO app.tenant_memberships (tenant_id, user_subject, role)
VALUES ('91000000-0000-4000-8000-000000000013', 'unreal-grant-test-user', 'owner');
INSERT INTO app.unreal_bridge_devices (id, tenant_id, user_subject, public_key_pem)
VALUES (
  '92000000-0000-4000-8000-000000000013',
  '91000000-0000-4000-8000-000000000013',
  'unreal-grant-test-user',
  '-----BEGIN PUBLIC KEY----- test-ed25519-public-key-material-abcdefghijklmnopqrstuvwxyz0123456789 -----END PUBLIC KEY-----'
);
INSERT INTO app.unreal_bridge_projects (id, tenant_id, device_id, display_name)
VALUES (
  '93000000-0000-4000-8000-000000000013',
  '91000000-0000-4000-8000-000000000013',
  '92000000-0000-4000-8000-000000000013',
  'Grant uniqueness project'
);

INSERT INTO app.unreal_bridge_project_grants (
  id, tenant_id, project_id, device_id, capability, granted_by_subject
) VALUES (
  '94000000-0000-4000-8000-000000000013',
  '91000000-0000-4000-8000-000000000013',
  '93000000-0000-4000-8000-000000000013',
  '92000000-0000-4000-8000-000000000013',
  'project:discover',
  'unreal-grant-test-user'
);

DO $$
BEGIN
  BEGIN
    INSERT INTO app.unreal_bridge_project_grants (
      id, tenant_id, project_id, device_id, capability, granted_by_subject
    ) VALUES (
      '95000000-0000-4000-8000-000000000013',
      '91000000-0000-4000-8000-000000000013',
      '93000000-0000-4000-8000-000000000013',
      '92000000-0000-4000-8000-000000000013',
      'project:discover',
      'unreal-grant-test-user'
    );
    RAISE EXCEPTION 'duplicate active project capability grant was accepted';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
END $$;

UPDATE app.unreal_bridge_project_grants
SET status = 'revoked', revoked_at = now()
WHERE id = '94000000-0000-4000-8000-000000000013';

INSERT INTO app.unreal_bridge_project_grants (
  id, tenant_id, project_id, device_id, capability, granted_by_subject
) VALUES (
  '96000000-0000-4000-8000-000000000013',
  '91000000-0000-4000-8000-000000000013',
  '93000000-0000-4000-8000-000000000013',
  '92000000-0000-4000-8000-000000000013',
  'project:discover',
  'unreal-grant-test-user'
);

ROLLBACK;
