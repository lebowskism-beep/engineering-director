BEGIN;
SET LOCAL ROLE ed_table_owner;
INSERT INTO app.tenants(id,name) VALUES('d1000000-0000-4000-8000-000000000001','Orchestration event test tenant');
INSERT INTO app.tenant_memberships(tenant_id,user_subject,role,status) VALUES('d1000000-0000-4000-8000-000000000001','orchestration-event-owner','owner','active');
INSERT INTO app.workspaces(id,tenant_id,created_by_subject,repository_url) VALUES('d2000000-0000-4000-8000-000000000002','d1000000-0000-4000-8000-000000000001','orchestration-event-owner','https://github.com/example/orchestration-event-test');
INSERT INTO app.agent_orchestrations(id,tenant_id,workspace_id,requested_by_subject,status,max_concurrency,plan_version)
VALUES('d3000000-0000-4000-8000-000000000003','d1000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-000000000002','orchestration-event-owner','queued',2,'event-test-v1');
UPDATE app.agent_orchestrations SET status='running',started_at=now() WHERE tenant_id='d1000000-0000-4000-8000-000000000001' AND workspace_id='d2000000-0000-4000-8000-000000000002' AND id='d3000000-0000-4000-8000-000000000003';
DO $verify$
DECLARE n integer; created_n integer; started_n integer; event_id uuid;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='app.agent_orchestration_activity_events'::regclass AND relrowsecurity AND relforcerowsecurity) THEN
  RAISE EXCEPTION 'orchestration activity RLS must be enabled and forced';
 END IF;
 IF has_table_privilege('ed_runtime','app.agent_orchestration_activity_events','INSERT')
  OR has_table_privilege('ed_runtime','app.agent_orchestration_activity_events','UPDATE')
  OR has_table_privilege('ed_runtime','app.agent_orchestration_activity_events','DELETE')
  OR NOT has_table_privilege('ed_runtime','app.agent_orchestration_activity_events','SELECT') THEN
  RAISE EXCEPTION 'runtime activity ledger privileges are too broad or incomplete';
 END IF;
 SELECT count(*)::integer,count(*) FILTER(WHERE event_type='orchestration.created')::integer,
 count(*) FILTER(WHERE event_type='orchestration.status_changed' AND from_status='queued' AND to_status='running')::integer,(array_agg(id))[1]
 INTO n,created_n,started_n,event_id FROM app.agent_orchestration_activity_events
 WHERE tenant_id='d1000000-0000-4000-8000-000000000001' AND workspace_id='d2000000-0000-4000-8000-000000000002' AND orchestration_id='d3000000-0000-4000-8000-000000000003';
 IF n<>2 OR created_n<>1 OR started_n<>1 OR event_id IS NULL THEN RAISE EXCEPTION 'Expected creation and status events; found %, %, %',n,created_n,started_n; END IF;
 BEGIN UPDATE app.agent_orchestration_activity_events SET summary='tampered' WHERE id=event_id; RAISE EXCEPTION 'Event update unexpectedly succeeded'; EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
 BEGIN DELETE FROM app.agent_orchestration_activity_events WHERE id=event_id; RAISE EXCEPTION 'Event deletion unexpectedly succeeded'; EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
END $verify$;
ROLLBACK;
