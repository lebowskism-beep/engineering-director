BEGIN;
GRANT ed_runtime_login TO CURRENT_USER;
SET LOCAL ROLE ed_table_owner;

INSERT INTO app.tenants(id,name)
VALUES('e1000000-0000-4000-8000-000000000001','Artifact finalization test tenant');
INSERT INTO app.tenant_memberships(tenant_id,user_subject,role,status)
VALUES('e1000000-0000-4000-8000-000000000001','artifact-finalizer','owner','active');
INSERT INTO app.workspaces(id,tenant_id,created_by_subject,repository_url)
VALUES('e2000000-0000-4000-8000-000000000002','e1000000-0000-4000-8000-000000000001','artifact-finalizer','https://github.com/example/artifact-finalization');
INSERT INTO app.agent_orchestrations(id,tenant_id,workspace_id,requested_by_subject,status,max_concurrency,plan_version)
VALUES('e3000000-0000-4000-8000-000000000003','e1000000-0000-4000-8000-000000000001','e2000000-0000-4000-8000-000000000002','artifact-finalizer','queued',2,'artifact-finalization-v1');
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
 'apprentice','[]'::jsonb,'artifact-finalizer'
);

DO $owner_checks$
BEGIN
  UPDATE app.project_artifacts SET storage_status='available'
  WHERE id='e4000000-0000-4000-8000-000000000004';
  IF NOT EXISTS (
    SELECT 1 FROM app.project_artifacts
    WHERE id='e4000000-0000-4000-8000-000000000004' AND storage_status='available'
  ) THEN RAISE EXCEPTION 'Verified upload finalization did not persist'; END IF;

  BEGIN
    UPDATE app.project_artifacts SET filename='tampered.zip'
    WHERE id='e4000000-0000-4000-8000-000000000004';
    RAISE EXCEPTION 'Artifact metadata mutation unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;

  BEGIN
    UPDATE app.project_artifacts SET storage_status='uploading'
    WHERE id='e4000000-0000-4000-8000-000000000004';
    RAISE EXCEPTION 'Artifact finalization reversal unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
END
$owner_checks$;

RESET ROLE;
SET LOCAL ROLE ed_runtime_login;
DO $runtime_checks$
BEGIN
  IF has_column_privilege('ed_runtime','app.project_artifacts','storage_status','UPDATE') IS NOT TRUE THEN
    RAISE EXCEPTION 'Runtime is missing the narrow storage_status update grant';
  END IF;
  IF has_column_privilege('ed_runtime','app.project_artifacts','filename','UPDATE') IS TRUE THEN
    RAISE EXCEPTION 'Runtime unexpectedly has artifact metadata update privilege';
  END IF;
  IF has_table_privilege('ed_runtime','app.project_artifacts','DELETE') IS TRUE
     OR has_table_privilege('ed_runtime','app.project_artifacts','TRUNCATE') IS TRUE THEN
    RAISE EXCEPTION 'Runtime unexpectedly has destructive artifact privileges';
  END IF;
END
$runtime_checks$;

ROLLBACK;
