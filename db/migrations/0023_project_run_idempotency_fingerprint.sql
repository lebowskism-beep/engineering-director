-- Persist a canonical SHA-256 fingerprint beside each new project-run request key.
-- This allows safe replay while rejecting reuse of the same key for a different plan.
BEGIN;

ALTER TABLE app.agent_orchestrations
  ADD COLUMN request_fingerprint text,
  ADD CONSTRAINT agent_orchestrations_request_fingerprint_check
    CHECK (request_fingerprint IS NULL OR request_fingerprint ~ '^[0-9a-f]{64}$');

CREATE OR REPLACE FUNCTION app.reject_project_run_plan_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $function$
BEGIN
  IF OLD.plan_version IS DISTINCT FROM NEW.plan_version
     OR OLD.project_name IS DISTINCT FROM NEW.project_name
     OR OLD.objective IS DISTINCT FROM NEW.objective
     OR OLD.project_brief IS DISTINCT FROM NEW.project_brief
     OR OLD.plan_snapshot IS DISTINCT FROM NEW.plan_snapshot
     OR OLD.acceptance_criteria IS DISTINCT FROM NEW.acceptance_criteria
     OR OLD.request_key IS DISTINCT FROM NEW.request_key
     OR OLD.source_revision IS DISTINCT FROM NEW.source_revision
     OR OLD.request_fingerprint IS DISTINCT FROM NEW.request_fingerprint THEN
    RAISE EXCEPTION 'project-run brief and plan snapshot are immutable'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER agent_orchestrations_reject_project_run_plan_mutation
  ON app.agent_orchestrations;

CREATE TRIGGER agent_orchestrations_reject_project_run_plan_mutation
BEFORE UPDATE OF plan_version, project_name, objective, project_brief,
  plan_snapshot, acceptance_criteria, request_key, source_revision, request_fingerprint
ON app.agent_orchestrations
FOR EACH ROW EXECUTE FUNCTION app.reject_project_run_plan_mutation();

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0023_project_run_idempotency_fingerprint')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
