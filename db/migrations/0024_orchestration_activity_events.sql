BEGIN;

-- The post-0014 migration identity is deliberately not a member of the app
-- schema's CREATE ACL. Create the table as its non-login owner instead.
SET ROLE ed_table_owner;
GRANT CREATE ON SCHEMA app TO ed_table_owner;

CREATE TABLE app.agent_orchestration_activity_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL,
 workspace_id uuid NOT NULL,
 orchestration_id uuid NOT NULL,
 event_type text NOT NULL CHECK (event_type IN ('orchestration.created','orchestration.status_changed')),
 actor_kind text NOT NULL DEFAULT 'system' CHECK (actor_kind = 'system'),
 actor_ref text CHECK (actor_ref IS NULL OR length(actor_ref) BETWEEN 1 AND 200),
 from_status text CHECK (from_status IS NULL OR from_status IN ('queued','running','waiting_for_approval','succeeded','failed','cancelled')),
 to_status text NOT NULL CHECK (to_status IN ('queued','running','waiting_for_approval','succeeded','failed','cancelled')),
 summary text NOT NULL CHECK (length(summary) BETWEEN 1 AND 240),
 details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details)='object' AND octet_length(details::text)<=2048),
 occurred_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY (tenant_id,workspace_id,orchestration_id)
   REFERENCES app.agent_orchestrations(tenant_id,workspace_id,id) ON DELETE RESTRICT
);
ALTER TABLE app.agent_orchestration_activity_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.agent_orchestration_activity_events FORCE ROW LEVEL SECURITY;
CREATE POLICY ed_table_owner_all ON app.agent_orchestration_activity_events
 FOR ALL TO ed_table_owner USING(true) WITH CHECK(true);
CREATE POLICY ed_function_owner_all ON app.agent_orchestration_activity_events
 FOR ALL TO ed_function_owner USING(true) WITH CHECK(true);
-- The migration identity inherits the table-owner and context-verifier roles.
-- Create this policy outside SET ROLE ed_table_owner so it can resolve the
-- narrowly granted app_private authorization predicate.
RESET ROLE;
CREATE POLICY ed_runtime_orchestration_activity_read ON app.agent_orchestration_activity_events
 FOR SELECT TO ed_runtime USING(app_private.context_allows_workspace_read(tenant_id,workspace_id));
SET ROLE ed_table_owner;
GRANT USAGE ON SCHEMA app TO ed_function_owner;
GRANT INSERT ON app.agent_orchestration_activity_events TO ed_function_owner;
GRANT SELECT ON app.agent_orchestration_activity_events TO ed_runtime;
REVOKE INSERT,UPDATE,DELETE ON app.agent_orchestration_activity_events FROM ed_runtime,PUBLIC;
CREATE INDEX agent_orchestration_activity_chronology_idx ON app.agent_orchestration_activity_events
 (tenant_id,workspace_id,orchestration_id,occurred_at,id);

-- The function owner receives temporary schema CREATE only while these two
-- trigger functions are defined. It receives no table ownership or mutation grant.
GRANT CREATE ON SCHEMA app TO ed_function_owner;
REVOKE CREATE ON SCHEMA app FROM ed_table_owner;
RESET ROLE;
SET ROLE ed_function_owner;

CREATE FUNCTION app.reject_agent_orchestration_activity_mutation()
RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,app,pg_temp AS $f$
BEGIN
 RAISE EXCEPTION 'agent_orchestration_activity_events is append-only; % is not permitted',TG_OP
 USING ERRCODE='55000';
END $f$;
REVOKE ALL ON FUNCTION app.reject_agent_orchestration_activity_mutation() FROM PUBLIC;

CREATE FUNCTION app.record_agent_orchestration_activity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,app,pg_temp AS $f$
DECLARE event_type_value text; prior_status text; event_summary text; event_details jsonb;
BEGIN
 IF TG_OP='INSERT' THEN
  event_type_value:='orchestration.created'; prior_status:=NULL; event_summary:='Project run created';
  event_details:=jsonb_build_object('planVersion',NEW.plan_version,'maxConcurrency',NEW.max_concurrency);
 ELSE
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;
  event_type_value:='orchestration.status_changed'; prior_status:=OLD.status;
  event_summary:=CASE NEW.status
   WHEN 'queued' THEN 'Project run queued'
   WHEN 'running' THEN 'Project run started'
   WHEN 'waiting_for_approval' THEN 'Project run waiting for approval'
   WHEN 'succeeded' THEN 'Project run completed successfully'
   WHEN 'failed' THEN 'Project run failed'
   WHEN 'cancelled' THEN 'Project run cancelled'
   ELSE 'Project run status changed' END;
  event_details:='{}'::jsonb;
 END IF;
 INSERT INTO app.agent_orchestration_activity_events
  (tenant_id,workspace_id,orchestration_id,event_type,actor_kind,from_status,to_status,summary,details)
 VALUES(NEW.tenant_id,NEW.workspace_id,NEW.id,event_type_value,'system',prior_status,NEW.status,event_summary,event_details);
 RETURN NEW;
END $f$;
REVOKE ALL ON FUNCTION app.record_agent_orchestration_activity() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reject_agent_orchestration_activity_mutation() TO ed_table_owner;
GRANT EXECUTE ON FUNCTION app.record_agent_orchestration_activity() TO ed_table_owner;

RESET ROLE;
SET ROLE ed_table_owner;

CREATE TRIGGER agent_orchestration_activity_events_reject_row_mutation
 BEFORE UPDATE OR DELETE ON app.agent_orchestration_activity_events
 FOR EACH ROW EXECUTE FUNCTION app.reject_agent_orchestration_activity_mutation();
CREATE TRIGGER agent_orchestration_activity_events_reject_truncate
 BEFORE TRUNCATE ON app.agent_orchestration_activity_events
 FOR EACH STATEMENT EXECUTE FUNCTION app.reject_agent_orchestration_activity_mutation();
ALTER TABLE app.agent_orchestration_activity_events
 ENABLE ALWAYS TRIGGER agent_orchestration_activity_events_reject_row_mutation;
ALTER TABLE app.agent_orchestration_activity_events
 ENABLE ALWAYS TRIGGER agent_orchestration_activity_events_reject_truncate;
CREATE TRIGGER agent_orchestrations_activity_after_insert
 AFTER INSERT ON app.agent_orchestrations
 FOR EACH ROW EXECUTE FUNCTION app.record_agent_orchestration_activity();
CREATE TRIGGER agent_orchestrations_activity_after_status_update
 AFTER UPDATE OF status ON app.agent_orchestrations
 FOR EACH ROW WHEN(OLD.status IS DISTINCT FROM NEW.status)
 EXECUTE FUNCTION app.record_agent_orchestration_activity();

REVOKE CREATE ON SCHEMA app FROM ed_function_owner;
INSERT INTO app.schema_migrations(migration_id)
 VALUES('0024_orchestration_activity_events') ON CONFLICT(migration_id) DO NOTHING;
RESET ROLE;
COMMIT;
