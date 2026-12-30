-- Bind every live local-worker lease to the exact durable orchestration task lease.
BEGIN;

DO $preconditions$
BEGIN
  IF NOT pg_has_role(current_user, 'ed_table_owner', 'MEMBER') THEN
    RAISE EXCEPTION 'Migration identity must be a member of ed_table_owner';
  END IF;
  -- Queued jobs may be adopted by the first fenced claim if their parent task,
  -- consumed grant and immutable snapshot still validate. The CHECK constraint
  -- below deliberately rejects any legacy leased job lacking a task fence.
END;
$preconditions$;

GRANT CREATE ON SCHEMA app TO ed_table_owner;
SET ROLE ed_table_owner;

ALTER TABLE app.local_worker_jobs
  ADD COLUMN task_lease_token uuid,
  ADD COLUMN task_attempt_number integer;

ALTER TABLE app.local_worker_jobs
  ADD CONSTRAINT local_worker_jobs_task_lease_binding_check
  CHECK (
    (status = 'queued' AND ((task_lease_token IS NULL AND task_attempt_number IS NULL)
      OR (task_lease_token IS NOT NULL AND task_attempt_number BETWEEN 1 AND 10)))
    OR
    (status = 'leased' AND task_lease_token IS NOT NULL AND task_attempt_number BETWEEN 1 AND 10)
    OR
    (status IN ('passed', 'failed', 'blocked', 'cancelled')
      AND (
        (task_lease_token IS NULL AND task_attempt_number IS NULL)
        OR (task_lease_token IS NOT NULL AND task_attempt_number BETWEEN 1 AND 10)
      ))
  );

CREATE INDEX local_worker_jobs_task_lease_binding_idx
  ON app.local_worker_jobs (tenant_id, workspace_id, orchestration_id, task_id, task_lease_token)
  WHERE task_lease_token IS NOT NULL;

CREATE OR REPLACE FUNCTION app.enforce_local_worker_task_lease_binding()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $function$
BEGIN
  IF NEW.status = 'leased' AND
     (NEW.task_lease_token IS NULL OR NEW.task_attempt_number IS NULL) THEN
    RAISE EXCEPTION 'a leased local-worker job must carry its orchestration task lease fence'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.status = 'queued' AND
     ((NEW.task_lease_token IS NULL) <> (NEW.task_attempt_number IS NULL)) THEN
    RAISE EXCEPTION 'a queued local-worker job must retain both task fence fields or neither'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status = 'leased' AND NEW.status = 'leased' AND
       (NEW.task_lease_token IS DISTINCT FROM OLD.task_lease_token OR
        NEW.task_attempt_number IS DISTINCT FROM OLD.task_attempt_number) THEN
      RAISE EXCEPTION 'the orchestration task lease fence is immutable during a worker lease'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION app.enforce_local_worker_task_lease_binding() FROM PUBLIC;
CREATE TRIGGER local_worker_jobs_require_task_lease_binding
BEFORE INSERT OR UPDATE OF status, task_lease_token, task_attempt_number ON app.local_worker_jobs
FOR EACH ROW EXECUTE FUNCTION app.enforce_local_worker_task_lease_binding();

RESET ROLE;
REVOKE CREATE ON SCHEMA app FROM ed_table_owner;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0046_local_worker_orchestration_task_lease_binding')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
