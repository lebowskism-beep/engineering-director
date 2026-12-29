BEGIN;

-- Keep the actor label useful while binding every user attribution to a
-- signed, active workspace context. The GUC below is only an intent marker.
SET ROLE ed_table_owner;
ALTER TABLE app.agent_orchestration_activity_events
  DROP CONSTRAINT agent_orchestration_activity_events_actor_kind_check,
  ADD CONSTRAINT agent_orchestration_activity_events_actor_kind_check
    CHECK (actor_kind IN ('system','user'));
ALTER TABLE app.agent_orchestration_activity_events
  DROP CONSTRAINT agent_orchestration_activity_events_actor_ref_check,
  ADD CONSTRAINT agent_orchestration_activity_events_actor_ref_check
    CHECK (actor_ref IS NULL OR length(actor_ref) BETWEEN 1 AND 255);
RESET ROLE;

GRANT USAGE ON SCHEMA app_private TO ed_function_owner;
GRANT CREATE ON SCHEMA app TO ed_function_owner;
GRANT EXECUTE ON FUNCTION app_private.verified_context() TO ed_function_owner;
GRANT EXECUTE ON FUNCTION app_private.context_allows_workspace_read(uuid,uuid) TO ed_function_owner;

SET ROLE ed_function_owner;
CREATE OR REPLACE FUNCTION app.record_agent_orchestration_activity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,app,app_private,pg_temp AS $f$
DECLARE
 event_type_value text;
 prior_status text;
 event_summary text;
 event_details jsonb;
 claims jsonb;
 actor_kind_value text := 'system';
 actor_ref_value text := NULL;
BEGIN
 claims := app_private.verified_context();

 IF TG_OP='INSERT' THEN
  event_type_value:='orchestration.created';
  prior_status:=NULL;
  event_summary:='Project run created';
  event_details:=jsonb_build_object('planVersion',NEW.plan_version,'maxConcurrency',NEW.max_concurrency);
  IF claims IS NOT NULL
     AND claims->>'kind'='tenant'
     AND claims->>'sub'=NEW.requested_by_subject
     AND (claims->>'tenant')::uuid=NEW.tenant_id
     AND (claims->>'workspace')::uuid=NEW.workspace_id
     AND app_private.context_allows_workspace_read(NEW.tenant_id,NEW.workspace_id) THEN
   actor_kind_value:='user';
   actor_ref_value:=NEW.requested_by_subject;
  END IF;
 ELSE
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;
  event_type_value:='orchestration.status_changed';
  prior_status:=OLD.status;
  event_summary:=CASE NEW.status
   WHEN 'queued' THEN 'Project run queued'
   WHEN 'running' THEN 'Project run started'
   WHEN 'waiting_for_approval' THEN 'Project run waiting for approval'
   WHEN 'succeeded' THEN 'Project run completed successfully'
   WHEN 'failed' THEN 'Project run failed'
   WHEN 'cancelled' THEN 'Project run cancelled'
   ELSE 'Project run status changed' END;
  event_details:='{}'::jsonb;

  IF NEW.status='cancelled'
     AND current_setting('app.orchestration_actor_kind',true)='user'
     AND claims IS NOT NULL
     AND claims->>'kind'='tenant'
     AND claims->>'tenant'=NEW.tenant_id::text
     AND claims->>'workspace'=NEW.workspace_id::text
     AND claims->>'sub' IS NOT NULL
     AND app_private.context_allows_workspace_read(NEW.tenant_id,NEW.workspace_id) THEN
   actor_kind_value:='user';
   actor_ref_value:=claims->>'sub';
  END IF;
 END IF;

 INSERT INTO app.agent_orchestration_activity_events
  (tenant_id,workspace_id,orchestration_id,event_type,actor_kind,actor_ref,from_status,to_status,summary,details)
 VALUES
  (NEW.tenant_id,NEW.workspace_id,NEW.id,event_type_value,actor_kind_value,actor_ref_value,prior_status,NEW.status,event_summary,event_details);
 RETURN NEW;
END $f$;
REVOKE ALL ON FUNCTION app.record_agent_orchestration_activity() FROM PUBLIC;
RESET ROLE;
REVOKE CREATE ON SCHEMA app FROM ed_function_owner;

INSERT INTO app.schema_migrations(migration_id)
 VALUES('0025_orchestration_activity_actor_attribution') ON CONFLICT(migration_id) DO NOTHING;
COMMIT;
