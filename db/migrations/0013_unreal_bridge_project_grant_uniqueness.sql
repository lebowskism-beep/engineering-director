-- Enforce one active grant per project capability and support owner-managed read-only discovery.
BEGIN;

-- Reconcile any pre-existing duplicate active rows deterministically before
-- adding the unique scope constraint. Keep the newest grant active.
WITH ranked AS (
  SELECT id,
         row_number() OVER (
           PARTITION BY tenant_id, project_id, device_id, capability
           ORDER BY created_at DESC, id
         ) AS position
  FROM app.unreal_bridge_project_grants
  WHERE status = 'active'
)
UPDATE app.unreal_bridge_project_grants AS grant_record
SET status = 'revoked', revoked_at = now()
FROM ranked
WHERE grant_record.id = ranked.id
  AND ranked.position > 1;

CREATE UNIQUE INDEX unreal_bridge_project_grants_active_scope_uidx
  ON app.unreal_bridge_project_grants (tenant_id, project_id, device_id, capability)
  WHERE status = 'active';

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0013_unreal_bridge_project_grant_uniqueness')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
