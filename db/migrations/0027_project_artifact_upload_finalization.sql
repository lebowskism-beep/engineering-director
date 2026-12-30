BEGIN;

GRANT CREATE ON SCHEMA app TO ed_table_owner;
GRANT USAGE ON SCHEMA app_private TO ed_table_owner;
SET ROLE ed_table_owner;
ALTER TABLE app.project_artifacts
  ADD COLUMN storage_status text NOT NULL DEFAULT 'uploading'
  CHECK (storage_status IN ('uploading','available'));

-- The object must be independently read back and hash-verified before the
-- registry row becomes visible to ordinary artifact readers.
RESET ROLE;
DROP POLICY IF EXISTS ed_runtime_project_artifacts_read ON app.project_artifacts;
CREATE POLICY ed_runtime_project_artifacts_read ON app.project_artifacts
  FOR SELECT TO ed_runtime
  -- Keep uploading reservations visible inside the authenticated workspace so
  -- concurrent version allocation can see every reserved version. Delivery
  -- queries must still filter storage_status='available'.
  USING (app_private.context_allows_workspace_read(tenant_id, workspace_id));

DROP POLICY IF EXISTS ed_runtime_project_artifacts_insert ON app.project_artifacts;
CREATE POLICY ed_runtime_project_artifacts_insert ON app.project_artifacts
  FOR INSERT TO ed_runtime
  WITH CHECK (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(created_by_subject)
    AND storage_status = 'uploading'
    AND acceptance_status = 'pending'
    AND acceptance_note IS NULL
    AND accepted_by_subject IS NULL
    AND accepted_at IS NULL
  );

CREATE POLICY ed_runtime_project_artifacts_finalize ON app.project_artifacts
  FOR UPDATE TO ed_runtime
  USING (
    storage_status = 'uploading'
    AND app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(created_by_subject)
  )
  WITH CHECK (
    storage_status = 'available'
    AND app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(created_by_subject)
  );

SET ROLE ed_table_owner;

CREATE OR REPLACE FUNCTION app.reject_project_artifact_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $function$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.storage_status = 'uploading'
     AND NEW.storage_status = 'available'
     AND (to_jsonb(NEW) - 'storage_status') = (to_jsonb(OLD) - 'storage_status') THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'project_artifacts is append-only except for verified upload finalization; % is not permitted', TG_OP
    USING ERRCODE = '55000';
END;
$function$;

GRANT UPDATE (storage_status) ON app.project_artifacts TO ed_runtime;
REVOKE UPDATE, DELETE, TRUNCATE ON app.project_artifacts FROM PUBLIC;
REVOKE UPDATE (id,tenant_id,workspace_id,orchestration_id,task_id,artifact_name,version,
  filename,media_type,byte_size,sha256,storage_provider,storage_bucket,storage_object_key,
  source_commit,source_snapshot_sha256,producing_lane,validation_evidence,acceptance_status,
  acceptance_note,accepted_by_subject,accepted_at,created_by_subject,created_at)
  ON app.project_artifacts FROM ed_runtime;

INSERT INTO app.schema_migrations(migration_id)
VALUES ('0027_project_artifact_upload_finalization')
ON CONFLICT (migration_id) DO NOTHING;

RESET ROLE;
COMMIT;
