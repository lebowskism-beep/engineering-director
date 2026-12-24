-- A lease-owner label is not an authenticated worker principal.
-- Until a task-scoped worker identity is verified by the database, activity
-- written by this trigger must not claim that a worker caused the transition.
BEGIN;

CREATE OR REPLACE FUNCTION app.record_agent_task_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  event_summary text;
  event_details jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN
    event_summary := 'Task queued';
    event_details := jsonb_build_object('role', NEW.role, 'attempt', NEW.attempt_count);
    INSERT INTO app.agent_task_activity_events (
      tenant_id, workspace_id, orchestration_id, task_id,
      event_type, actor_kind, actor_ref, from_status, to_status,
      summary, details
    ) VALUES (
      NEW.tenant_id, NEW.workspace_id, NEW.orchestration_id, NEW.id,
      'task.created', 'system', NULL, NULL, NEW.status,
      event_summary, event_details
    );
    RETURN NEW;
  END IF;

  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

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
    'task.status_changed', 'system', NULL,
    OLD.status, NEW.status, event_summary, event_details
  );
  RETURN NEW;
END;
$function$;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0013_unverified_worker_actor_attribution')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
