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

-- A task/snapshot may have only one live local-worker job. A later
-- explicitly retried task may create a new job after the previous one is terminal.
CREATE UNIQUE INDEX local_worker_jobs_one_active_task_snapshot_idx
  ON app.local_worker_jobs (tenant_id, workspace_id, task_id, snapshot_id, capability)
  WHERE status IN ('queued', 'leased');

-- Database-level defense: no caller may create a local-worker job for a
-- provider-lane task, even if it bypasses the coordinator helper.
CREATE OR REPLACE FUNCTION app.enforce_local_worker_job_execution_grant()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $function$
DECLARE
  grant_valid boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.execution_grant_id IS DISTINCT FROM OLD.execution_grant_id
       OR NEW.execution_grant_actor_subject IS DISTINCT FROM OLD.execution_grant_actor_subject THEN
      RAISE EXCEPTION 'worker job execution grant is immutable'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM app.local_worker_execution_grants AS grant_row
    WHERE grant_row.tenant_id = NEW.tenant_id
      AND grant_row.workspace_id = NEW.workspace_id
      AND grant_row.id = NEW.execution_grant_id
      AND grant_row.orchestration_id = NEW.orchestration_id
      AND grant_row.task_id = NEW.task_id
      AND grant_row.snapshot_id = NEW.snapshot_id
      AND grant_row.snapshot_sha256 = NEW.snapshot_sha256
      AND grant_row.workspace_revision = NEW.workspace_revision
      AND grant_row.capability = NEW.capability
      AND grant_row.task_digest = NEW.task_digest
      AND grant_row.granted_by_subject = NEW.execution_grant_actor_subject
      AND grant_row.consumed_at IS NOT NULL
      AND grant_row.revoked_at IS NULL
      AND grant_row.expires_at > grant_row.consumed_at
      AND grant_row.expires_at > clock_timestamp()
      AND EXISTS (
        SELECT 1 FROM app.agent_tasks AS task
        WHERE task.tenant_id = grant_row.tenant_id
          AND task.workspace_id = grant_row.workspace_id
          AND task.orchestration_id = grant_row.orchestration_id
          AND task.id = grant_row.task_id
          AND task.execution_target = 'local_worker'
          AND task.status IN ('queued', 'ready')
      )
      AND EXISTS (
        SELECT 1
        FROM app.workspace_snapshots AS snapshot
        INNER JOIN app.workspaces AS workspace
          ON workspace.tenant_id = snapshot.tenant_id
         AND workspace.id = snapshot.workspace_id
        WHERE snapshot.tenant_id = grant_row.tenant_id
          AND snapshot.workspace_id = grant_row.workspace_id
          AND snapshot.id = grant_row.snapshot_id
          AND snapshot.status = 'committed'
          AND snapshot.archive_sha256 = grant_row.snapshot_sha256
          AND snapshot.workspace_revision = grant_row.workspace_revision
          AND workspace.revision = grant_row.workspace_revision
      )
  ) INTO grant_valid;

  IF NOT COALESCE(grant_valid, false) THEN
    RAISE EXCEPTION 'worker job requires a consumed task-bound grant for a local_worker task'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA app FROM ed_table_owner;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0045_orchestration_task_execution_target')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
