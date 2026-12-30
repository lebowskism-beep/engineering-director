-- Persist a typed execution lane so the generic provider scheduler cannot
-- claim work explicitly assigned to the paired local-worker path.
BEGIN;

DO $preconditions$
BEGIN
  IF NOT pg_has_role(current_user, 'ed_table_owner', 'MEMBER') THEN
    RAISE EXCEPTION 'Migration identity must be a member of ed_table_owner';
  END IF;
END;
$preconditions$;

GRANT CREATE ON SCHEMA app TO ed_table_owner;
SET ROLE ed_table_owner;

ALTER TABLE app.agent_tasks
  ADD COLUMN execution_target text NOT NULL DEFAULT 'provider'
  CHECK (execution_target IN ('provider', 'local_worker'));

CREATE INDEX agent_tasks_local_worker_ready_idx
  ON app.agent_tasks (tenant_id, workspace_id, orchestration_id, created_at, id)
  WHERE execution_target = 'local_worker'
    AND status IN ('queued', 'ready');

RESET ROLE;
REVOKE CREATE ON SCHEMA app FROM ed_table_owner;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0045_orchestration_task_execution_target')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
