-- The capability grant scope must have at most one active grant.
DO $$
DECLARE
  tenant_id uuid := '10000000-0000-4000-8000-000000000001';
  device_id uuid := '20000000-0000-4000-8000-000000000002';
  project_id uuid := '30000000-0000-4000-8000-000000000003';
  grantor text := 'unreal-grant-test-owner';
BEGIN
  INSERT INTO app.tenants (id, name, status)
  VALUES (tenant_id, 'Unreal grant test tenant', 'active')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO app.tenant_memberships (tenant_id, user_subject, role, status)
  VALUES (tenant_id, grantor, 'owner', 'active')
  ON CONFLICT (tenant_id, user_subject) DO UPDATE
    SET role = 'owner', status = 'active';

  INSERT INTO app.unreal_bridge_devices (id, tenant_id, user_subject, public_key_pem)
  VALUES (
    device_id,
    tenant_id,
    grantor,
    '-----BEGIN PUBLIC KEY-----' || repeat('A', 80) || '-----END PUBLIC KEY-----'
  )
  ON CONFLICT (tenant_id, id) DO NOTHING;

  INSERT INTO app.unreal_bridge_projects (id, tenant_id, device_id, display_name)
  VALUES (project_id, tenant_id, device_id, 'Grant test project')
  ON CONFLICT (tenant_id, id, device_id) DO NOTHING;

  INSERT INTO app.unreal_bridge_project_grants (
    id, tenant_id, project_id, device_id, capability, granted_by_subject
  )
  VALUES (
    '40000000-0000-4000-8000-000000000004',
    tenant_id, project_id, device_id, 'project:discover', grantor
  );

  BEGIN
    INSERT INTO app.unreal_bridge_project_grants (
      id, tenant_id, project_id, device_id, capability, granted_by_subject
    )
    VALUES (
      '40000000-0000-4000-8000-000000000005',
      tenant_id, project_id, device_id, 'project:discover', grantor
    );
    RAISE EXCEPTION 'Expected duplicate active grant to be rejected';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  UPDATE app.unreal_bridge_project_grants
  SET status = 'revoked', revoked_at = now()
  WHERE tenant_id = tenant_id AND project_id = project_id AND device_id = device_id;

  INSERT INTO app.unreal_bridge_project_grants (
    id, tenant_id, project_id, device_id, capability, granted_by_subject
  )
  VALUES (
    '40000000-0000-4000-8000-000000000006',
    tenant_id, project_id, device_id, 'project:discover', grantor
  );

  DELETE FROM app.unreal_bridge_project_grants WHERE tenant_id = tenant_id;
  DELETE FROM app.unreal_bridge_projects WHERE tenant_id = tenant_id;
  DELETE FROM app.unreal_bridge_devices WHERE tenant_id = tenant_id;
  DELETE FROM app.tenant_memberships WHERE tenant_id = tenant_id;
  DELETE FROM app.tenants WHERE id = tenant_id;
END $$;
