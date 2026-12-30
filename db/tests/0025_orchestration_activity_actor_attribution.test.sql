BEGIN;
SET LOCAL ROLE ed_table_owner;
INSERT INTO app.tenants(id,name)
 VALUES('e1000000-0000-4000-8000-000000000001','Orchestration actor test tenant');
INSERT INTO app.tenant_memberships(tenant_id,user_subject,role,status)
 VALUES('e1000000-0000-4000-8000-000000000001','orchestration-actor-owner','owner','active');
INSERT INTO app.workspaces(id,tenant_id,created_by_subject,repository_url)
 VALUES('e2000000-0000-4000-8000-000000000002','e1000000-0000-4000-8000-000000000001','orchestration-actor-owner','https://github.com/example/orchestration-actor-test');
INSERT INTO app.agent_orchestrations(id,tenant_id,workspace_id,requested_by_subject,status,max_concurrency,plan_version)
 VALUES('e3000000-0000-4000-8000-000000000003','e1000000-0000-4000-8000-000000000001','e2000000-0000-4000-8000-000000000002','orchestration-actor-owner','queued',2,'actor-test-v1');
-- An untrusted GUC alone must never turn a system event into a user event.
SELECT set_config('app.orchestration_actor_kind','user',true);
UPDATE app.agent_orchestrations SET status='running'
 WHERE tenant_id='e1000000-0000-4000-8000-000000000001'
   AND workspace_id='e2000000-0000-4000-8000-000000000002'
   AND id='e3000000-0000-4000-8000-000000000003';
DO $verify$
DECLARE n integer; spoofed integer;
BEGIN
 IF NOT EXISTS (
  SELECT 1 FROM pg_constraint
  WHERE conrelid='app.agent_orchestration_activity_events'::regclass
    AND conname='agent_orchestration_activity_events_actor_kind_check'
    AND pg_get_constraintdef(oid) LIKE '%user%'
 ) THEN RAISE EXCEPTION 'User actor kind is not supported by the event ledger'; END IF;
 SELECT count(*)::integer,
        count(*) FILTER(WHERE actor_kind='user' OR actor_ref IS NOT NULL)::integer
 INTO n,spoofed
 FROM app.agent_orchestration_activity_events
 WHERE tenant_id='e1000000-0000-4000-8000-000000000001'
   AND workspace_id='e2000000-0000-4000-8000-000000000002'
   AND orchestration_id='e3000000-0000-4000-8000-000000000003';
 IF n<>2 THEN RAISE EXCEPTION 'Expected two lifecycle events; found %',n; END IF;
 IF spoofed<>0 THEN RAISE EXCEPTION 'An unsigned actor marker was trusted'; END IF;
END $verify$;
ROLLBACK;
