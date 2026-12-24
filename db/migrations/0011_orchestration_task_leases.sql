BEGIN;

ALTER TABLE app.agent_tasks
  ADD COLUMN IF NOT EXISTS lease_owner text,
  ADD COLUMN IF NOT EXISTS lease_token uuid,
  ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz;

-- Existing running tasks predate fencing. Fail them closed so an unfenced
-- worker cannot commit a result after this migration is installed.
UPDATE app.agent_tasks
SET status = 'timed-out',
    error_code = 'lease_migration_reset',
    completed_at = now(),
    updated_at = now()
WHERE status = 'running';

ALTER TABLE app.agent_tasks
  DROP CONSTRAINT IF EXISTS agent_tasks_lease_state_check,
  ADD CONSTRAINT agent_tasks_lease_state_check CHECK (
    (
      status = 'running'
      AND lease_owner IS NOT NULL
      AND length(lease_owner) BETWEEN 1 AND 200
      AND lease_token IS NOT NULL
      AND lease_expires_at IS NOT NULL
    )
    OR
    (
      status <> 'running'
      AND lease_owner IS NULL
      AND lease_token IS NULL
      AND lease_expires_at IS NULL
    )
  );

CREATE INDEX IF NOT EXISTS agent_tasks_expired_lease_idx
  ON app.agent_tasks (tenant_id, workspace_id, orchestration_id, lease_expires_at)
  WHERE status = 'running';

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0011_orchestration_task_leases')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
