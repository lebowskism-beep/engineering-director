BEGIN;
GRANT ed_runtime_login TO CURRENT_USER;
SET LOCAL ROLE ed_table_owner;
INSERT INTO app.tenants(id,name) VALUES('e1000000-0000-4000-8000-000000000001','Artifact registry test tenant');
INSERT INTO app.tenant_memberships(tenant_id,user_subject,role,status)
VALUES('e1000000-0000-4000-8000-000000000001','artifact-registry-owner','owner','active');
INSERT INTO app.workspaces(id,tenant_id,created_by_subject,repository_url)
VALUES('e2000000-0000-4000-8000-000000000002','e1000000-0000-4000-8000-000000000001','artifact-registry-owner','https://github.com/example/artifact-registry-test');
INSERT INTO app.agent_orchestrations(id,tenant_id,workspace_id,requested_by_subject,status,max_concurrency,plan_version)
VALUES('e3000000-0000-4000-8000-000000000003','e1000000-0000-4000-8000-000000000001','e2000000-0000-4000-8000-000000000002','artifact-registry-owner','queued',2,'artifact-test-v1');
INSERT INTO app.project_artifacts(
 id,tenant_id,workspace_id,orchestration_id,artifact_name,version,filename,media_type,
 byte_size,sha256,storage_object_key,producing_lane,validation_evidence,created_by_subject
) VALUES (
 'e4000000-0000-4000-8000-000000000004',
 'e1000000-0000-4000-8000-000000000001',
 'e2000000-0000-4000-8000-000000000002',
 'e3000000-0000-4000-8000-000000000003',
 'release-package',1,'release.zip','application/zip',128,
 repeat('a',64),
 'tenants/e1000000-0000-4000-8000-000000000001/workspaces/e2000000-0000-4000-8000-000000000002/artifacts/e3000000-0000-4000-8000-000000000003/e4000000-0000-4000-8000-000000000004/v1/'||repeat('a',64)||'.artifact',
 'apprentice','[]'::jsonb,'artifact-registry-owner'
);
SET LOCAL ROLE ed_runtime_login;
DO $scope$
DECLARE visible_count integer;
BEGIN
 SELECT count(*) INTO visible_count FROM app.project_artifacts;
 IF visible_count <> 0 THEN
   RAISE EXCEPTION 'An unsigned runtime context unexpectedly read artifact rows';
 END IF;
END $scope$;
RESET ROLE;
SET LOCAL ROLE ed_table_owner;
DO $verify$
DECLARE row_count integer;
BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM pg_class
   WHERE oid='app.project_artifacts'::regclass AND relrowsecurity AND relforcerowsecurity
 ) THEN RAISE EXCEPTION 'Artifact registry must force RLS'; END IF;
 IF has_table_privilege('ed_runtime','app.project_artifacts','UPDATE')
   OR has_table_privilege('ed_runtime','app.project_artifacts','DELETE')
   OR has_table_privilege('ed_runtime','app.project_artifacts','TRUNCATE')
   OR NOT has_table_privilege('ed_runtime','app.project_artifacts','SELECT')
   OR NOT has_table_privilege('ed_runtime','app.project_artifacts','INSERT') THEN
   RAISE EXCEPTION 'Artifact runtime grants are not append-only read/insert'; END IF;
 SELECT count(*) INTO row_count FROM app.project_artifacts
 WHERE id='e4000000-0000-4000-8000-000000000004';
 IF row_count <> 1 THEN RAISE EXCEPTION 'Artifact row was not persisted'; END IF;
 BEGIN
   UPDATE app.project_artifacts SET filename='tampered.zip'
   WHERE id='e4000000-0000-4000-8000-000000000004';
   RAISE EXCEPTION 'Artifact update unexpectedly succeeded';
 EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
 BEGIN
   DELETE FROM app.project_artifacts
   WHERE id='e4000000-0000-4000-8000-000000000004';
   RAISE EXCEPTION 'Artifact deletion unexpectedly succeeded';
 EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
 BEGIN
   INSERT INTO app.project_artifacts(
    id,tenant_id,workspace_id,orchestration_id,artifact_name,version,filename,media_type,
    byte_size,sha256,storage_object_key,producing_lane,created_by_subject
   ) VALUES (
    'e4000000-0000-4000-8000-000000000005',
    'e1000000-0000-4000-8000-000000000001',
    'e2000000-0000-4000-8000-000000000002',
    'e3000000-0000-4000-8000-000000000003',
    'release-package',1,'duplicate.zip','application/zip',128,
    repeat('b',64),
    'tenants/e1000000-0000-4000-8000-000000000001/workspaces/e3000000-0000-4000-8000-000000000003/artifacts/e3000000-0000-4000-8000-000000000003/e4000000-0000-4000-8000-000000000005/v1/'||repeat('b',64)||'.artifact',
    'apprentice','artifact-registry-owner'
   );
   RAISE EXCEPTION 'Duplicate artifact version unexpectedly succeeded';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN
   INSERT INTO app.project_artifacts(
    id,tenant_id,workspace_id,orchestration_id,artifact_name,version,filename,media_type,
    byte_size,sha256,storage_object_key,producing_lane,created_by_subject
   ) VALUES (
    'e4000000-0000-4000-8000-000000000006',
    'e1000000-0000-4000-8000-000000000001',
    'e2000000-0000-4000-8000-000000000002',
    'e3000000-0000-4000-8000-000000000003',
    'bad-key',1,'bad.zip','application/zip',128,
    repeat('c',64),'../../outside','apprentice','artifact-registry-owner'
   );
   RAISE EXCEPTION 'Invalid object key unexpectedly succeeded';
 EXCEPTION WHEN check_violation THEN NULL; END;
END $verify$;
ROLLBACK;
