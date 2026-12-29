-- Explicit, task- and snapshot-bound approval for local worker execution.
BEGIN;

DO $preconditions$
BEGIN
  IF NOT pg_has_role(current_user, 'ed_table_owner', 'MEMBER') THEN
    RAISE EXCEPTION 'Migration identity must be a member of ed_table_owner';
  END IF;
END;
$preconditions$;

GRANT CREATE ON SCHEMA app TO ed_table_owner;
GRANT USAGE ON SCHEMA app_private TO ed_table_owner;
SET ROLE ed_table_owner;

CREATE TABLE app.local_worker_execution_grants (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  orchestration_id uuid NOT NULL,
  task_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  snapshot_sha256 text NOT NULL CHECK (snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  workspace_revision bigint NOT NULL CHECK (workspace_revision >= 0),
  capability text NOT NULL CHECK (capability IN ('node_builtin_tests')),
  task_digest text NOT NULL CHECK (task_digest ~ '^[0-9a-f]{64}$'),
  granted_by_subject text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  revoked_at timestamptz,
  FOREIGN KEY (tenant_id, workspace_id, orchestration_id, task_id)
    REFERENCES app.agent_tasks (tenant_id, workspace_id, orchestration_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, workspace_id, snapshot_id)
    REFERENCES app.workspace_snapshots (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, granted_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '1 hour'),
  CHECK (consumed_at IS NULL OR consumed_at >= created_at),
  CHECK (revoked_at IS NULL OR revoked_at >= created_at),
  CHECK (NOT (consumed_at IS NOT NULL AND revoked_at IS NOT NULL)),
  UNIQUE (tenant_id, workspace_id, id)
);

ALTER TABLE app.local_worker_jobs
  ADD COLUMN execution_grant_id uuid;
ALTER TABLE app.local_worker_jobs
  ADD COLUMN execution_grant_actor_subject text
  CHECK (execution_grant_actor_subject IS NULL OR length(execution_grant_actor_subject) BETWEEN 1 AND 255);
ALTER TABLE app.local_worker_jobs
  ADD CONSTRAINT local_worker_jobs_execution_grant_actor_fk
  FOREIGN KEY (tenant_id, execution_grant_actor_subject)
  REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT;

-- Jobs created before explicit grants existed must never remain claimable.
-- Expire their live attempts first, then cancel queued/leased jobs atomically.
UPDATE app.local_worker_job_attempts AS attempt
SET status = 'expired',
    completed_at = now()
FROM app.local_worker_jobs AS job
WHERE attempt.tenant_id = job.tenant_id
  AND attempt.workspace_id = job.workspace_id
  AND attempt.job_id = job.id
  AND job.execution_grant_id IS NULL
  AND job.status = 'leased'
  AND attempt.status = 'leased';

UPDATE app.local_worker_jobs
SET status = 'cancelled',
    completed_at = now(),
    error_code = 'execution_grant_required',
    lease_worker_id = NULL,
    lease_started_at = NULL,
    lease_expires_at = NULL
WHERE execution_grant_id IS NULL
  AND status IN ('queued', 'leased');
ALTER TABLE app.local_worker_jobs
  ADD CONSTRAINT local_worker_jobs_execution_grant_fk
  FOREIGN KEY (tenant_id, workspace_id, execution_grant_id)
  REFERENCES app.local_worker_execution_grants (tenant_id, workspace_id, id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX local_worker_jobs_execution_grant_unique_idx
  ON app.local_worker_jobs (execution_grant_id)
  WHERE execution_grant_id IS NOT NULL;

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
    RAISE EXCEPTION 'worker job requires a consumed task-bound execution grant'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION app.enforce_local_worker_job_execution_grant() FROM PUBLIC;
CREATE TRIGGER local_worker_jobs_require_execution_grant
BEFORE INSERT OR UPDATE OF execution_grant_id, execution_grant_actor_subject ON app.local_worker_jobs
FOR EACH ROW EXECUTE FUNCTION app.enforce_local_worker_job_execution_grant();

DROP POLICY ed_runtime_local_worker_jobs_insert ON app.local_worker_jobs;
CREATE POLICY ed_runtime_local_worker_jobs_insert ON app.local_worker_jobs
  FOR INSERT TO ed_runtime
  WITH CHECK (
    status = 'queued'
    AND execution_grant_id IS NOT NULL
    AND execution_grant_actor_subject IS NOT NULL
    AND lease_worker_id IS NULL
    AND lease_started_at IS NULL
    AND lease_expires_at IS NULL
    AND attempt_count = 0
    AND fencing_token = 0
    AND app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(execution_grant_actor_subject)
    AND EXISTS (
      SELECT 1 FROM app.workspace_snapshots AS snapshot
      INNER JOIN app.workspaces AS workspace
        ON workspace.tenant_id = snapshot.tenant_id
       AND workspace.id = snapshot.workspace_id
      WHERE snapshot.tenant_id = local_worker_jobs.tenant_id
        AND snapshot.workspace_id = local_worker_jobs.workspace_id
        AND snapshot.id = local_worker_jobs.snapshot_id
        AND snapshot.status = 'committed'
        AND snapshot.workspace_revision = local_worker_jobs.workspace_revision
        AND snapshot.archive_sha256 = local_worker_jobs.snapshot_sha256
        AND snapshot.byte_count = local_worker_jobs.snapshot_bytes
        AND snapshot.file_count = local_worker_jobs.snapshot_files
        AND snapshot.source_commit IS NOT DISTINCT FROM local_worker_jobs.repository_commit
        AND workspace.revision = local_worker_jobs.workspace_revision
    )
    AND EXISTS (
      SELECT 1 FROM app.agent_tasks AS task
      WHERE task.tenant_id = local_worker_jobs.tenant_id
        AND task.workspace_id = local_worker_jobs.workspace_id
        AND task.orchestration_id = local_worker_jobs.orchestration_id
        AND task.id = local_worker_jobs.task_id
        AND task.status IN ('queued', 'ready')
    )
  );

CREATE INDEX local_worker_execution_grants_lookup_idx
  ON app.local_worker_execution_grants
    (tenant_id, workspace_id, task_id, capability, task_digest, expires_at)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;

ALTER TABLE app.local_worker_execution_grants OWNER TO ed_table_owner;
ALTER TABLE app.local_worker_execution_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.local_worker_execution_grants FORCE ROW LEVEL SECURITY;

CREATE POLICY ed_table_owner_all ON app.local_worker_execution_grants
  FOR ALL TO ed_table_owner USING (true) WITH CHECK (true);

CREATE POLICY ed_runtime_execution_grants_read ON app.local_worker_execution_grants
  FOR SELECT TO ed_runtime
  USING (app_private.context_allows_workspace_read(tenant_id, workspace_id));

CREATE POLICY ed_runtime_execution_grants_insert ON app.local_worker_execution_grants
  FOR INSERT TO ed_runtime
  WITH CHECK (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(granted_by_subject)
    AND EXISTS (
      SELECT 1 FROM app.tenant_memberships AS membership
      WHERE membership.tenant_id = local_worker_execution_grants.tenant_id
        AND membership.user_subject = local_worker_execution_grants.granted_by_subject
        AND membership.status = 'active'
        AND membership.role IN ('owner', 'admin')
    )
    AND consumed_at IS NULL
    AND revoked_at IS NULL
    AND expires_at > now()
    AND EXISTS (
      SELECT 1
      FROM app.agent_tasks AS task
      WHERE task.tenant_id = local_worker_execution_grants.tenant_id
        AND task.workspace_id = local_worker_execution_grants.workspace_id
        AND task.orchestration_id = local_worker_execution_grants.orchestration_id
        AND task.id = local_worker_execution_grants.task_id
        AND task.status IN ('queued', 'ready')
    )
    AND EXISTS (
      SELECT 1
      FROM app.workspace_snapshots AS snapshot
      INNER JOIN app.workspaces AS workspace
        ON workspace.tenant_id = snapshot.tenant_id
       AND workspace.id = snapshot.workspace_id
      WHERE snapshot.tenant_id = local_worker_execution_grants.tenant_id
        AND snapshot.workspace_id = local_worker_execution_grants.workspace_id
        AND snapshot.id = local_worker_execution_grants.snapshot_id
        AND snapshot.status = 'committed'
        AND snapshot.archive_sha256 = local_worker_execution_grants.snapshot_sha256
        AND snapshot.workspace_revision = local_worker_execution_grants.workspace_revision
        AND workspace.revision = local_worker_execution_grants.workspace_revision
    )
  );

CREATE POLICY ed_runtime_execution_grants_update ON app.local_worker_execution_grants
  FOR UPDATE TO ed_runtime
  USING (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(granted_by_subject)
    AND consumed_at IS NULL
    AND revoked_at IS NULL
    AND EXISTS (
      SELECT 1 FROM app.tenant_memberships AS membership
      WHERE membership.tenant_id = local_worker_execution_grants.tenant_id
        AND membership.user_subject = local_worker_execution_grants.granted_by_subject
        AND membership.status = 'active'
        AND membership.role IN ('owner', 'admin')
    )
  )
  WITH CHECK (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(granted_by_subject)
    AND EXISTS (
      SELECT 1 FROM app.tenant_memberships AS membership
      WHERE membership.tenant_id = local_worker_execution_grants.tenant_id
        AND membership.user_subject = local_worker_execution_grants.granted_by_subject
        AND membership.status = 'active'
        AND membership.role IN ('owner', 'admin')
    )
  );

CREATE OR REPLACE FUNCTION app.enforce_local_worker_execution_grant_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
       OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
       OR NEW.orchestration_id IS DISTINCT FROM OLD.orchestration_id
       OR NEW.task_id IS DISTINCT FROM OLD.task_id
       OR NEW.snapshot_id IS DISTINCT FROM OLD.snapshot_id
       OR NEW.snapshot_sha256 IS DISTINCT FROM OLD.snapshot_sha256
       OR NEW.workspace_revision IS DISTINCT FROM OLD.workspace_revision
       OR NEW.capability IS DISTINCT FROM OLD.capability
       OR NEW.task_digest IS DISTINCT FROM OLD.task_digest
       OR NEW.granted_by_subject IS DISTINCT FROM OLD.granted_by_subject
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
       OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
       OR OLD.consumed_at IS NOT NULL
       OR OLD.revoked_at IS NOT NULL
       OR NOT (
         (OLD.consumed_at IS NULL AND NEW.consumed_at IS NOT NULL AND NEW.revoked_at IS NULL)
         OR (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL AND NEW.consumed_at IS NULL)
       ) THEN
      RAISE EXCEPTION 'execution grant provenance is immutable and may only be consumed or revoked once'
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.consumed_at IS NOT NULL OR NEW.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'new execution grants must be active and unused'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE'
     AND OLD.consumed_at IS NULL
     AND NEW.consumed_at IS NOT NULL
     AND (NEW.expires_at <= clock_timestamp() OR NEW.consumed_at > clock_timestamp()) THEN
    RAISE EXCEPTION 'expired execution grants cannot be consumed'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION app.enforce_local_worker_execution_grant_state() FROM PUBLIC;
CREATE TRIGGER local_worker_execution_grants_enforce_state
BEFORE INSERT OR UPDATE ON app.local_worker_execution_grants
FOR EACH ROW EXECUTE FUNCTION app.enforce_local_worker_execution_grant_state();

REVOKE ALL ON app.local_worker_execution_grants FROM PUBLIC, ed_runtime;
GRANT SELECT, INSERT ON app.local_worker_execution_grants TO ed_runtime;
GRANT UPDATE (consumed_at, revoked_at) ON app.local_worker_execution_grants TO ed_runtime;

RESET ROLE;
REVOKE CREATE ON SCHEMA app FROM ed_table_owner;
REVOKE USAGE ON SCHEMA app_private FROM ed_table_owner;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0021_local_worker_execution_grants')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
