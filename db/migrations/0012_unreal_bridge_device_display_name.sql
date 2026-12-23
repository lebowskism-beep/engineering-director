-- Preserve the trusted local companion's display name for device inventory.
BEGIN;

ALTER TABLE app.unreal_bridge_devices
  ADD COLUMN display_name text NOT NULL DEFAULT 'Unreal companion'
    CHECK (length(display_name) BETWEEN 1 AND 80);

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0012_unreal_bridge_device_display_name')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
