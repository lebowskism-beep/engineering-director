-- Enforce one active grant per project capability and support owner-managed read-only discovery.
BEGIN;

CREATE UNIQUE INDEX unreal_bridge_project_grants_active_scope_uidx
  ON app.unreal_bridge_project_grants (tenant_id, project_id, device_id, capability)
  WHERE status = 'active';

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0013_unreal_bridge_project_grant_uniqueness')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
