-- Durable, bounded queue for the first read-only Unreal companion operation.
BEGIN;

CREATE TABLE app.unreal_bridge_commands (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  device_id uuid NOT NULL,
  project_id uuid NOT NULL,
  grant_id uuid NOT NULL,
  requested_by_subject text NOT NULL,
  cancelled_by_subject text,
  operation text NOT NULL CHECK (operation = 'project:discover'),
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'claimed', 'completed', 'failed', 'cancelled', 'expired')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  claimed_at timestamptz,
  lease_expires_at timestamptz,
  finished_at timestamptz,
  result jsonb,
  failure_code text,
  FOREIGN KEY (tenant_id, project_id, device_id)
    REFERENCES app.unreal_bridge_projects (tenant_id, id, device_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, grant_id)
    REFERENCES app.unreal_bridge_project_grants (tenant_id, id) ON DELETE RESTRICT,
  CHECK (expires_at > created_at),
  CHECK ((state = 'cancelled') = (cancelled_by_subject IS NOT NULL)),
  CHECK ((state = 'claimed') = (lease_expires_at IS NOT NULL)),
  CHECK ((state IN ('completed', 'failed', 'cancelled', 'expired')) = (finished_at IS NOT NULL)),
  CHECK (result IS NULL OR octet_length(result::text) <= 65536),
  CHECK (failure_code IS NULL OR failure_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  CHECK ((state = 'completed' AND result IS NOT NULL AND failure_code IS NULL)
      OR (state = 'failed' AND result IS NULL AND failure_code IS NOT NULL)
      OR (state NOT IN ('completed', 'failed') AND result IS NULL AND failure_code IS NULL))
);

CREATE INDEX unreal_bridge_commands_device_queue_idx
  ON app.unreal_bridge_commands (tenant_id, device_id, state, created_at, id);

CREATE INDEX unreal_bridge_commands_expiry_idx
  ON app.unreal_bridge_commands (expires_at)
  WHERE state IN ('pending', 'claimed');

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0014_unreal_bridge_command_queue')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
