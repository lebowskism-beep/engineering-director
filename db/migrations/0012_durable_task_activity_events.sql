BEGIN;

CREATE TABLE app.agent_task_activity_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  orchestration_id uuid NOT NULL,
  task_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('task.created', 'task.status_changed')),
  actor_kind text NOT NULL CHECK (actor_kind IN ('system', 'worker')),
  actor_ref text CHECK (actor_ref IS NULL OR length(actor_ref) BETWEEN 1 AND 200),
  from_status text CHECK (from_status IS NULL OR from_status IN (
    'queued', 'ready', 'running', 'waiting-for-approval',
    'succeeded', 'failed', 'blocked', 'cancelled', 'timed-out'
  )),
  to_status text NOT NULL CHECK (to_status IN (
    'queued', 'ready', 'running', 'waiting-for-approval',
    'succeeded', 'failed', 'blocked', 'cancelled', 'timed-out'
  )),
  summary text NOT NULL CHECK (length(summary) BETWEEN 1 AND 240),
  details jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(details) = 'object' AND octet_length(details::text) <= 2048),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, workspace_id, orchestration_id, task_id)
    REFERENCES app.agent_tasks (tenant_id, workspace_id, orchestration_id, id)
    ON DELETE RESTRICT
);

REVOKE UPDATE, DELETE, TRUNCATE ON app.agent_task_activity_events FROM PUBLIC;

-- Prevent accidental mutation even when the current runtime role owns this table.
-- This is not a substitute for separate migration-owner and runtime roles:
-- an owner can still alter or disable triggers.
CREATE OR REPLACE FUNCTION app.reject_agent_task_activity_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
BEGIN
  RAISE EXCEPTION 'agent_task_activity_events is append-only; % is not permitted', TG_OP
    USING ERRCODE = '55000';
END;
$function$;

REVOKE ALL ON FUNCTION app.reject_agent_task_activity_mutation() FROM PUBLIC;

CREATE TRIGGER agent_task_activity_events_reject_row_mutation
BEFORE UPDATE OR DELETE ON app.agent_task_activity_events
FOR EACH ROW EXECUTE FUNCTION app.reject_agent_task_activity_mutation();

CREATE TRIGGER agent_task_activity_events_reject_truncate
BEFORE TRUNCATE ON app.agent_task_activity_events
FOR EACH STATEMENT EXECUTE FUNCTION app.reject_agent_task_activity_mutation();

ALTER TABLE app.agent_task_activity_events
  ENABLE ALWAYS TRIGGER agent_task_activity_events_reject_row_mutation;
ALTER TABLE app.agent_task_activity_events
  ENABLE ALWAYS TRIGGER agent_task_activity_events_reject_truncate;

CREATE INDEX agent_task_activity_task_chronology_idx
  ON app.agent_task_activity_events
    (tenant_id, workspace_id, orchestration_id, task_id, id);
CREATE INDEX agent_task_activity_orchestration_chronology_idx
  ON app.agent_task_activity_events
    (tenant_id, workspace_id, orchestration_id, id);

CREATE OR REPLACE FUNCTION app.record_agent_task_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  event_actor_kind text;
  event_actor_ref text;
  event_summary text;
  event_details jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN
    event_actor_kind := 'system';
    event_actor_ref := NULL;
    event_summary := 'Task queued';
    event_details := jsonb_build_object('role', NEW.role, 'attempt', NEW.attempt_count);
    INSERT INTO app.agent_task_activity_events (
      tenant_id, workspace_id, orchestration_id, task_id,
      event_type, actor_kind, actor_ref, from_status, to_status,
      summary, details
    ) VALUES (
      NEW.tenant_id, NEW.workspace_id, NEW.orchestration_id, NEW.id,
      'task.created', event_actor_kind, event_actor_ref, NULL, NEW.status,
      event_summary, event_details
    );
    RETURN NEW;
  END IF;

  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  event_actor_kind := CASE WHEN COALESCE(NEW.lease_owner, OLD.lease_owner) IS NOT NULL THEN 'worker' ELSE 'system' END;
  event_actor_ref := COALESCE(NEW.lease_owner, OLD.lease_owner);
  event_summary := CASE NEW.status
    WHEN 'ready' THEN 'Task ready for execution'
    WHEN 'running' THEN 'Task execution started'
    WHEN 'waiting-for-approval' THEN 'Task waiting for approval'
    WHEN 'succeeded' THEN 'Task completed successfully'
    WHEN 'failed' THEN 'Task failed'
    WHEN 'blocked' THEN 'Task blocked by a prerequisite'
    WHEN 'cancelled' THEN 'Task cancelled'
    WHEN 'timed-out' THEN 'Task execution timed out'
    WHEN 'queued' THEN 'Task returned to queue'
    ELSE 'Task status changed'
  END;
  event_details := jsonb_build_object(
    'role', NEW.role,
    'attempt', NEW.attempt_count,
    'errorCode', NEW.error_code
  );

  INSERT INTO app.agent_task_activity_events (
    tenant_id, workspace_id, orchestration_id, task_id,
    event_type, actor_kind, actor_ref, from_status, to_status,
    summary, details
  ) VALUES (
    NEW.tenant_id, NEW.workspace_id, NEW.orchestration_id, NEW.id,
    'task.status_changed', event_actor_kind, event_actor_ref,
    OLD.status, NEW.status, event_summary, event_details
  );
  RETURN NEW;
END;
$function$;

CREATE TRIGGER agent_tasks_activity_after_insert
AFTER INSERT ON app.agent_tasks
FOR EACH ROW EXECUTE FUNCTION app.record_agent_task_activity();

CREATE TRIGGER agent_tasks_activity_after_status_update
AFTER UPDATE OF status ON app.agent_tasks
FOR EACH ROW
WHEN (OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION app.record_agent_task_activity();

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0012_durable_task_activity_events')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
