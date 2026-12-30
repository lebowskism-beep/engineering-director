-- Durable, tenant-scoped queue, fenced attempts and immutable worker results.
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

CREATE TABLE app.local_worker_jobs (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  orchestration_id uuid NOT NULL,
  task_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  capability text NOT NULL CHECK (capability IN ('node_builtin_tests')),
  task_digest text NOT NULL CHECK (task_digest ~ '^[0-9a-f]{64}$'),
  workspace_revision bigint NOT NULL CHECK (workspace_revision >= 0),
  repository_commit text CHECK (repository_commit IS NULL OR repository_commit ~ '^[0-9a-f]{40}$'),
  snapshot_sha256 text NOT NULL CHECK (snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  snapshot_bytes integer NOT NULL CHECK (snapshot_bytes BETWEEN 1 AND 20000000),
  snapshot_files integer NOT NULL CHECK (snapshot_files BETWEEN 1 AND 400),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'leased', 'passed', 'failed', 'blocked', 'cancelled')),
  priority integer NOT NULL DEFAULT 0 CHECK (priority BETWEEN -100 AND 100),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 2 CHECK (max_attempts BETWEEN 1 AND 10),
  max_runtime_ms integer NOT NULL CHECK (max_runtime_ms BETWEEN 5000 AND 60000),
  fencing_token bigint NOT NULL DEFAULT 0 CHECK (fencing_token >= 0),
  lease_worker_id uuid,
  lease_started_at timestamptz,
  lease_expires_at timestamptz,
  available_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 100),
  UNIQUE (tenant_id, workspace_id, id),
  FOREIGN KEY (tenant_id, workspace_id, orchestration_id, task_id)
    REFERENCES app.agent_tasks (tenant_id, workspace_id, orchestration_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, workspace_id, snapshot_id)
    REFERENCES app.workspace_snapshots (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, workspace_id, lease_worker_id)
    REFERENCES app.local_workers (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  CHECK (attempt_count <= max_attempts),
  CHECK (
    (status = 'leased' AND lease_worker_id IS NOT NULL AND lease_started_at IS NOT NULL AND lease_expires_at IS NOT NULL AND completed_at IS NULL)
    OR
    (status = 'queued' AND lease_worker_id IS NULL AND lease_started_at IS NULL AND lease_expires_at IS NULL AND completed_at IS NULL)
    OR
    (status IN ('passed', 'failed', 'blocked', 'cancelled')
      AND lease_worker_id IS NULL AND lease_started_at IS NULL AND lease_expires_at IS NULL AND completed_at IS NOT NULL)
  )
);

CREATE INDEX local_worker_jobs_claim_idx
  ON app.local_worker_jobs (tenant_id, workspace_id, capability, priority DESC, available_at, created_at)
  WHERE status = 'queued';
CREATE INDEX local_worker_jobs_lease_expiry_idx
  ON app.local_worker_jobs (tenant_id, workspace_id, lease_expires_at)
  WHERE status = 'leased';

CREATE TABLE app.local_worker_job_attempts (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  job_id uuid NOT NULL,
  worker_id uuid NOT NULL,
  attempt_number integer NOT NULL CHECK (attempt_number BETWEEN 1 AND 10),
  fencing_token bigint NOT NULL CHECK (fencing_token > 0),
  status text NOT NULL DEFAULT 'leased'
    CHECK (status IN ('leased', 'passed', 'failed', 'blocked', 'cancelled', 'expired')),
  leased_at timestamptz NOT NULL DEFAULT now(),
  lease_expires_at timestamptz NOT NULL,
  completed_at timestamptz,
  result_sha256 text CHECK (result_sha256 IS NULL OR result_sha256 ~ '^[0-9a-f]{64}$'),
  UNIQUE (tenant_id, workspace_id, job_id, id),
  UNIQUE (tenant_id, workspace_id, job_id, attempt_number),
  UNIQUE (tenant_id, workspace_id, job_id, fencing_token),
  FOREIGN KEY (tenant_id, workspace_id, job_id)
    REFERENCES app.local_worker_jobs (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, workspace_id, worker_id)
    REFERENCES app.local_workers (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  CHECK (
    (status = 'leased' AND completed_at IS NULL AND result_sha256 IS NULL)
    OR (status <> 'leased' AND completed_at IS NOT NULL)
  )
);

CREATE INDEX local_worker_job_attempts_worker_idx
  ON app.local_worker_job_attempts (tenant_id, workspace_id, worker_id, leased_at DESC);

CREATE TABLE app.local_worker_job_results (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  job_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  worker_id uuid NOT NULL,
  fencing_token bigint NOT NULL CHECK (fencing_token > 0),
  capability text NOT NULL CHECK (capability IN ('node_builtin_tests')),
  status text NOT NULL CHECK (status IN ('passed', 'failed', 'blocked', 'cancelled')),
  exit_code integer CHECK (exit_code IS NULL OR exit_code BETWEEN 0 AND 255),
  snapshot_sha256 text NOT NULL CHECK (snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  duration_ms integer NOT NULL CHECK (duration_ms BETWEEN 0 AND 60000),
  runtime_id text NOT NULL CHECK (length(runtime_id) BETWEEN 1 AND 120),
  stdout text NOT NULL DEFAULT '' CHECK (octet_length(stdout) <= 16000),
  stderr text NOT NULL DEFAULT '' CHECK (octet_length(stderr) <= 16000),
  artifacts jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(artifacts) = 'array' AND octet_length(artifacts::text) <= 8192),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, job_id, attempt_id),
  FOREIGN KEY (tenant_id, workspace_id, job_id, attempt_id)
    REFERENCES app.local_worker_job_attempts (tenant_id, workspace_id, job_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, workspace_id, worker_id)
    REFERENCES app.local_workers (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  CHECK (
    (status = 'passed' AND exit_code = 0)
    OR (status = 'failed' AND exit_code IS NOT NULL AND exit_code <> 0)
    OR (status IN ('blocked', 'cancelled') AND exit_code IS NULL)
  )
);

CREATE INDEX local_worker_job_results_task_idx
  ON app.local_worker_job_results (tenant_id, workspace_id, job_id, created_at DESC);

ALTER TABLE app.local_worker_jobs OWNER TO ed_table_owner;
ALTER TABLE app.local_worker_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.local_worker_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY ed_table_owner_all ON app.local_worker_jobs
  FOR ALL TO ed_table_owner USING (true) WITH CHECK (true);
CREATE POLICY ed_runtime_local_worker_jobs_read ON app.local_worker_jobs
  FOR SELECT TO ed_runtime
  USING (app_private.context_allows_workspace_read(tenant_id, workspace_id));
CREATE POLICY ed_runtime_local_worker_jobs_insert ON app.local_worker_jobs
  FOR INSERT TO ed_runtime
  WITH CHECK (
    status = 'queued'
    AND lease_worker_id IS NULL
    AND lease_started_at IS NULL
    AND lease_expires_at IS NULL
    AND attempt_count = 0
    AND fencing_token = 0
    AND app_private.context_allows_workspace(tenant_id, workspace_id)
    AND EXISTS (
      SELECT 1 FROM app.workspace_snapshots snapshot
      WHERE snapshot.tenant_id = local_worker_jobs.tenant_id
        AND snapshot.workspace_id = local_worker_jobs.workspace_id
        AND snapshot.id = local_worker_jobs.snapshot_id
        AND snapshot.status = 'committed'
        AND snapshot.workspace_revision = local_worker_jobs.workspace_revision
        AND snapshot.archive_sha256 = local_worker_jobs.snapshot_sha256
        AND snapshot.byte_count = local_worker_jobs.snapshot_bytes
        AND snapshot.file_count = local_worker_jobs.snapshot_files
        AND snapshot.source_commit IS NOT DISTINCT FROM local_worker_jobs.repository_commit
    )
    AND EXISTS (
      SELECT 1 FROM app.agent_tasks task
      WHERE task.tenant_id = local_worker_jobs.tenant_id
        AND task.workspace_id = local_worker_jobs.workspace_id
        AND task.orchestration_id = local_worker_jobs.orchestration_id
        AND task.id = local_worker_jobs.task_id
        AND task.status IN ('queued', 'ready', 'running')
    )
  );
CREATE POLICY ed_runtime_local_worker_jobs_update ON app.local_worker_jobs
  FOR UPDATE TO ed_runtime
  USING (app_private.context_allows_workspace(tenant_id, workspace_id))
  WITH CHECK (app_private.context_allows_workspace(tenant_id, workspace_id));

ALTER TABLE app.local_worker_job_attempts OWNER TO ed_table_owner;
ALTER TABLE app.local_worker_job_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.local_worker_job_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY ed_table_owner_all ON app.local_worker_job_attempts
  FOR ALL TO ed_table_owner USING (true) WITH CHECK (true);
CREATE POLICY ed_runtime_local_worker_attempts_read ON app.local_worker_job_attempts
  FOR SELECT TO ed_runtime
  USING (app_private.context_allows_workspace_read(tenant_id, workspace_id));
CREATE POLICY ed_runtime_local_worker_attempts_insert ON app.local_worker_job_attempts
  FOR INSERT TO ed_runtime
  WITH CHECK (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND EXISTS (
      SELECT 1 FROM app.local_worker_jobs job
      WHERE job.tenant_id = local_worker_job_attempts.tenant_id
        AND job.workspace_id = local_worker_job_attempts.workspace_id
        AND job.id = local_worker_job_attempts.job_id
        AND job.status = 'leased'
        AND job.lease_worker_id = local_worker_job_attempts.worker_id
        AND job.fencing_token = local_worker_job_attempts.fencing_token
        AND job.lease_expires_at = local_worker_job_attempts.lease_expires_at
    )
  );
CREATE POLICY ed_runtime_local_worker_attempts_update ON app.local_worker_job_attempts
  FOR UPDATE TO ed_runtime
  USING (app_private.context_allows_workspace(tenant_id, workspace_id) AND status = 'leased')
  WITH CHECK (app_private.context_allows_workspace(tenant_id, workspace_id));

ALTER TABLE app.local_worker_job_results OWNER TO ed_table_owner;
ALTER TABLE app.local_worker_job_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.local_worker_job_results FORCE ROW LEVEL SECURITY;
CREATE POLICY ed_table_owner_all ON app.local_worker_job_results
  FOR ALL TO ed_table_owner USING (true) WITH CHECK (true);
CREATE POLICY ed_runtime_local_worker_results_read ON app.local_worker_job_results
  FOR SELECT TO ed_runtime
  USING (app_private.context_allows_workspace_read(tenant_id, workspace_id));
CREATE POLICY ed_runtime_local_worker_results_insert ON app.local_worker_job_results
  FOR INSERT TO ed_runtime
  WITH CHECK (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND EXISTS (
      SELECT 1
      FROM app.local_worker_jobs job
      INNER JOIN app.local_worker_job_attempts attempt
        ON attempt.tenant_id = job.tenant_id
       AND attempt.workspace_id = job.workspace_id
       AND attempt.job_id = job.id
      WHERE job.tenant_id = local_worker_job_results.tenant_id
        AND job.workspace_id = local_worker_job_results.workspace_id
        AND job.id = local_worker_job_results.job_id
        AND attempt.id = local_worker_job_results.attempt_id
        AND job.status = 'leased'
        AND job.lease_worker_id = local_worker_job_results.worker_id
        AND job.fencing_token = local_worker_job_results.fencing_token
        AND job.snapshot_sha256 = local_worker_job_results.snapshot_sha256
        AND job.capability = local_worker_job_results.capability
        AND attempt.status = 'leased'
        AND attempt.worker_id = local_worker_job_results.worker_id
        AND attempt.fencing_token = local_worker_job_results.fencing_token
        AND attempt.lease_expires_at > now()
    )
  );

-- Enforce the lease and terminal-result state machine in PostgreSQL too.
CREATE OR REPLACE FUNCTION app.enforce_local_worker_job_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $function$
DECLARE
  worker_active boolean;
  expired_attempt_exists boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'queued'
       OR NEW.attempt_count <> 0
       OR NEW.fencing_token <> 0
       OR NEW.lease_worker_id IS NOT NULL
       OR NEW.lease_expires_at IS NOT NULL THEN
      RAISE EXCEPTION 'new worker jobs must enter the queue without a lease'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
       OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
       OR NEW.orchestration_id IS DISTINCT FROM OLD.orchestration_id
       OR NEW.task_id IS DISTINCT FROM OLD.task_id
       OR NEW.snapshot_id IS DISTINCT FROM OLD.snapshot_id
       OR NEW.capability IS DISTINCT FROM OLD.capability
       OR NEW.task_digest IS DISTINCT FROM OLD.task_digest
       OR NEW.workspace_revision IS DISTINCT FROM OLD.workspace_revision
       OR NEW.repository_commit IS DISTINCT FROM OLD.repository_commit
       OR NEW.snapshot_sha256 IS DISTINCT FROM OLD.snapshot_sha256
       OR NEW.snapshot_bytes IS DISTINCT FROM OLD.snapshot_bytes
       OR NEW.snapshot_files IS DISTINCT FROM OLD.snapshot_files
       OR NEW.max_attempts IS DISTINCT FROM OLD.max_attempts
       OR NEW.max_runtime_ms IS DISTINCT FROM OLD.max_runtime_ms
       OR NEW.priority IS DISTINCT FROM OLD.priority
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'worker job provenance and execution limits are immutable'
        USING ERRCODE = '23514';
    END IF;

    IF OLD.status = 'queued' AND NEW.status = 'leased' THEN
      IF NEW.attempt_count <> OLD.attempt_count + 1
         OR NEW.fencing_token <> OLD.fencing_token + 1 THEN
        RAISE EXCEPTION 'a new worker lease must advance attempt and fencing counters exactly once'
          USING ERRCODE = '23514';
      END IF;
    ELSIF OLD.status = 'leased' AND NEW.status = 'leased' THEN
      IF NEW.attempt_count <> OLD.attempt_count
         OR NEW.fencing_token <> OLD.fencing_token
         OR NEW.lease_worker_id IS DISTINCT FROM OLD.lease_worker_id
         OR NEW.lease_expires_at <= OLD.lease_expires_at THEN
        RAISE EXCEPTION 'worker lease renewal cannot change ownership or reduce its expiry'
          USING ERRCODE = '23514';
      END IF;
    ELSIF OLD.status = 'leased' AND NEW.status = 'queued' THEN
      SELECT EXISTS (
        SELECT 1 FROM app.local_worker_job_attempts attempt
        WHERE attempt.tenant_id = OLD.tenant_id
          AND attempt.workspace_id = OLD.workspace_id
          AND attempt.job_id = OLD.id
          AND attempt.worker_id = OLD.lease_worker_id
          AND attempt.fencing_token = OLD.fencing_token
          AND attempt.status = 'expired'
      ) INTO expired_attempt_exists;
      IF OLD.lease_expires_at > now()
         OR NOT expired_attempt_exists
         OR NEW.attempt_count <> OLD.attempt_count
         OR NEW.fencing_token <> OLD.fencing_token THEN
        RAISE EXCEPTION 'a worker job can only be requeued after its matching lease expires'
          USING ERRCODE = '23514';
      END IF;
    ELSIF NOT (
      (OLD.status = 'queued' AND NEW.status = 'cancelled')
      OR (OLD.status = 'leased' AND NEW.status IN ('passed', 'failed', 'blocked', 'cancelled'))
    ) AND OLD.status IS DISTINCT FROM NEW.status THEN
      RAISE EXCEPTION 'worker job state transition is not permitted'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.status = 'leased' THEN
    IF TG_OP = 'INSERT' THEN
      NEW.lease_started_at := now();
    ELSIF OLD.status IS DISTINCT FROM 'leased' THEN
      NEW.lease_started_at := now();
    ELSE
      NEW.lease_started_at := OLD.lease_started_at;
    END IF;
    SELECT worker.status = 'active' AND NEW.capability = ANY(worker.capabilities)
      INTO worker_active
    FROM app.local_workers AS worker
    WHERE worker.tenant_id = NEW.tenant_id
      AND worker.workspace_id = NEW.workspace_id
      AND worker.id = NEW.lease_worker_id;
    IF COALESCE(worker_active, false) IS NOT TRUE
       OR NEW.lease_expires_at <= now()
       OR NEW.lease_expires_at > NEW.lease_started_at + (NEW.max_runtime_ms * interval '1 millisecond') THEN
      RAISE EXCEPTION 'worker job lease does not match an active capable worker or runtime bound'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    NEW.lease_started_at := NULL;
  END IF;

  IF TG_OP = 'UPDATE'
     AND NEW.status IN ('passed', 'failed', 'blocked')
     AND OLD.status = 'leased'
     AND NOT EXISTS (
       SELECT 1 FROM app.local_worker_job_attempts AS attempt
       WHERE attempt.tenant_id = NEW.tenant_id
         AND attempt.workspace_id = NEW.workspace_id
         AND attempt.job_id = NEW.id
         AND attempt.worker_id = OLD.lease_worker_id
         AND attempt.fencing_token = OLD.fencing_token
         AND attempt.status = NEW.status
     ) THEN
    RAISE EXCEPTION 'terminal worker job state requires its matching completed attempt'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE'
     AND NEW.status IN ('passed', 'failed', 'blocked')
     AND OLD.status IS DISTINCT FROM NEW.status
     AND NOT EXISTS (
       SELECT 1 FROM app.local_worker_job_results AS result
       WHERE result.tenant_id = NEW.tenant_id
         AND result.workspace_id = NEW.workspace_id
         AND result.job_id = NEW.id
         AND result.fencing_token = NEW.fencing_token
         AND result.status = NEW.status
     )
     OR (
       TG_OP = 'UPDATE'
       AND OLD.status = 'leased'
       AND NEW.status = 'cancelled'
       AND NOT EXISTS (
         SELECT 1 FROM app.local_worker_job_attempts AS attempt
         WHERE attempt.tenant_id = NEW.tenant_id
           AND attempt.workspace_id = NEW.workspace_id
           AND attempt.job_id = NEW.id
           AND attempt.worker_id = OLD.lease_worker_id
           AND attempt.fencing_token = OLD.fencing_token
           AND attempt.status = 'cancelled'
       )
     ) THEN
    RAISE EXCEPTION 'terminal worker job state requires a matching immutable result'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION app.enforce_local_worker_attempt_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $function$
DECLARE
  job_runtime_ms integer;
  job_lease_started_at timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
       OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
       OR NEW.job_id IS DISTINCT FROM OLD.job_id
       OR NEW.worker_id IS DISTINCT FROM OLD.worker_id
       OR NEW.attempt_number IS DISTINCT FROM OLD.attempt_number
       OR NEW.fencing_token IS DISTINCT FROM OLD.fencing_token
       OR NEW.leased_at IS DISTINCT FROM OLD.leased_at THEN
      RAISE EXCEPTION 'worker attempt identity and fencing provenance are immutable'
        USING ERRCODE = '23514';
    END IF;
    IF OLD.status = 'leased' AND NEW.status = 'leased' THEN
      IF NEW.lease_expires_at <= OLD.lease_expires_at
         OR NEW.completed_at IS NOT NULL
         OR NEW.result_sha256 IS NOT NULL THEN
        RAISE EXCEPTION 'worker attempt renewal must extend only its active lease'
          USING ERRCODE = '23514';
      END IF;
    ELSIF OLD.status = 'leased' AND NEW.status IN ('passed', 'failed', 'blocked', 'cancelled', 'expired') THEN
      IF NEW.lease_expires_at IS DISTINCT FROM OLD.lease_expires_at
         OR NEW.completed_at IS NULL
         OR (NEW.status IN ('passed', 'failed', 'blocked') AND NEW.result_sha256 IS NULL) THEN
        RAISE EXCEPTION 'worker attempt completion metadata is invalid'
          USING ERRCODE = '23514';
      END IF;
    ELSIF OLD.status IS DISTINCT FROM NEW.status THEN
      RAISE EXCEPTION 'worker attempt state transition is not permitted'
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.status <> 'leased'
     OR NEW.completed_at IS NOT NULL
     OR NEW.result_sha256 IS NOT NULL THEN
    RAISE EXCEPTION 'new worker attempts must begin in the leased state'
      USING ERRCODE = '23514';
  END IF;

  SELECT job.max_runtime_ms, job.lease_started_at
    INTO job_runtime_ms, job_lease_started_at
  FROM app.local_worker_jobs AS job
  WHERE job.tenant_id = NEW.tenant_id
    AND job.workspace_id = NEW.workspace_id
    AND job.id = NEW.job_id
    AND job.status = 'leased'
    AND job.lease_worker_id = NEW.worker_id
    AND job.fencing_token = NEW.fencing_token
    AND job.lease_expires_at = NEW.lease_expires_at;
  IF TG_OP = 'INSERT' THEN
    NEW.leased_at := job_lease_started_at;
  ELSE
    NEW.leased_at := OLD.leased_at;
  END IF;
  IF job_runtime_ms IS NULL
     OR NEW.leased_at IS DISTINCT FROM job_lease_started_at
     OR NEW.lease_expires_at <= NEW.leased_at
     OR NEW.lease_expires_at > NEW.leased_at + (job_runtime_ms * interval '1 millisecond') THEN
    RAISE EXCEPTION 'worker attempt does not match the active fenced job lease'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE'
     AND NEW.status IN ('passed', 'failed', 'blocked')
     AND OLD.status IS DISTINCT FROM NEW.status
     AND NOT EXISTS (
       SELECT 1 FROM app.local_worker_job_results AS result
       WHERE result.tenant_id = NEW.tenant_id
         AND result.workspace_id = NEW.workspace_id
         AND result.job_id = NEW.job_id
         AND result.attempt_id = NEW.id
         AND result.worker_id = NEW.worker_id
         AND result.fencing_token = NEW.fencing_token
         AND result.status = NEW.status
     ) THEN
    RAISE EXCEPTION 'terminal worker attempt requires its matching immutable result'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION app.enforce_local_worker_job_state() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.enforce_local_worker_attempt_state() FROM PUBLIC;
CREATE TRIGGER local_worker_jobs_enforce_state
BEFORE INSERT OR UPDATE ON app.local_worker_jobs
FOR EACH ROW EXECUTE FUNCTION app.enforce_local_worker_job_state();
CREATE TRIGGER local_worker_attempts_enforce_state
BEFORE INSERT OR UPDATE ON app.local_worker_job_attempts
FOR EACH ROW EXECUTE FUNCTION app.enforce_local_worker_attempt_state();

REVOKE ALL ON app.local_worker_jobs, app.local_worker_job_attempts, app.local_worker_job_results FROM PUBLIC;
REVOKE ALL ON app.local_worker_jobs, app.local_worker_job_attempts, app.local_worker_job_results FROM ed_runtime;
GRANT SELECT, INSERT ON app.local_worker_jobs TO ed_runtime;
GRANT UPDATE (status, attempt_count, fencing_token, lease_worker_id, lease_expires_at, available_at, completed_at, error_code)
  ON app.local_worker_jobs TO ed_runtime;
GRANT SELECT, INSERT ON app.local_worker_job_attempts TO ed_runtime;
GRANT UPDATE (status, lease_expires_at, completed_at, result_sha256)
  ON app.local_worker_job_attempts TO ed_runtime;
GRANT SELECT, INSERT ON app.local_worker_job_results TO ed_runtime;

REVOKE CREATE ON SCHEMA app FROM ed_table_owner;
REVOKE USAGE ON SCHEMA app_private FROM ed_table_owner;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0020_local_worker_job_queue')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
