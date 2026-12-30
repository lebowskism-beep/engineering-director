BEGIN;

SET ROLE ed_table_owner;
GRANT CREATE ON SCHEMA app TO ed_table_owner;

CREATE TABLE app.project_artifacts (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  orchestration_id uuid NOT NULL,
  task_id uuid,
  artifact_name text NOT NULL CHECK (artifact_name ~ '^[a-z0-9][a-z0-9_-]*([.][a-z0-9_-]+)*
  version integer NOT NULL CHECK (version BETWEEN 1 AND 2147483647),
  filename text NOT NULL CHECK (
    length(filename) BETWEEN 1 AND 180
    AND filename = btrim(filename)
    AND filename NOT IN ('.','..')
    AND position('/' in filename) = 0
    AND position(chr(92) in filename) = 0
    AND filename !~ '[[:cntrl:]]'
  ),
  media_type text NOT NULL CHECK (
    length(media_type) BETWEEN 3 AND 127
    AND media_type ~ '^[a-z0-9][a-z0-9!#$&^_.+-]*/[a-z0-9][a-z0-9!#$&^_.+-]*$'
  ),
  byte_size bigint NOT NULL CHECK (byte_size BETWEEN 1 AND 25000000),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_provider text NOT NULL DEFAULT 'neon_object_storage'
    CHECK (storage_provider = 'neon_object_storage'),
  storage_bucket text NOT NULL DEFAULT 'engineering-workspaces'
    CHECK (storage_bucket = 'engineering-workspaces'),
  storage_object_key text NOT NULL CHECK (length(storage_object_key) <= 1024),
  source_commit text CHECK (source_commit IS NULL OR source_commit ~ '^[0-9a-f]{40}$'),
  source_snapshot_sha256 text CHECK (source_snapshot_sha256 IS NULL OR source_snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  producing_lane text NOT NULL CHECK (producing_lane IN (
    'apprentice','nova-chat','nova-coding','specialist','local-worker'
  )),
  validation_evidence jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(validation_evidence) = 'array' AND octet_length(validation_evidence::text) <= 32768),
  acceptance_status text NOT NULL DEFAULT 'pending'
    CHECK (acceptance_status IN ('pending','passed','failed','accepted_with_exception')),
  acceptance_note text,
  accepted_by_subject text,
  accepted_at timestamptz,
  created_by_subject text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, orchestration_id, artifact_name, version),
  UNIQUE (tenant_id, workspace_id, id),
  FOREIGN KEY (tenant_id, workspace_id, orchestration_id)
    REFERENCES app.agent_orchestrations(tenant_id, workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, workspace_id, orchestration_id, task_id)
    REFERENCES app.agent_tasks(tenant_id, workspace_id, orchestration_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_subject)
    REFERENCES app.tenant_memberships(tenant_id, user_subject) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, accepted_by_subject)
    REFERENCES app.tenant_memberships(tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (storage_object_key =
    'tenants/' || tenant_id::text || '/workspaces/' || workspace_id::text ||
    '/artifacts/' || orchestration_id::text || '/' || id::text ||
    '/v' || version::text || '/' || sha256 || '.artifact'),
  CHECK (
    (acceptance_status = 'accepted_with_exception'
      AND acceptance_note IS NOT NULL AND length(acceptance_note) BETWEEN 1 AND 2000
      AND accepted_by_subject IS NOT NULL AND accepted_at IS NOT NULL)
    OR
    (acceptance_status <> 'accepted_with_exception'
      AND acceptance_note IS NULL AND accepted_by_subject IS NULL AND accepted_at IS NULL)
  )
);

ALTER TABLE app.project_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.project_artifacts FORCE ROW LEVEL SECURITY;
CREATE POLICY ed_table_owner_all ON app.project_artifacts
  FOR ALL TO ed_table_owner USING (true) WITH CHECK (true);
CREATE POLICY ed_runtime_project_artifacts_read ON app.project_artifacts
  FOR SELECT TO ed_runtime
  USING (app_private.context_allows_workspace_read(tenant_id, workspace_id));
CREATE POLICY ed_runtime_project_artifacts_insert ON app.project_artifacts
  FOR INSERT TO ed_runtime
  WITH CHECK (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(created_by_subject)
    AND acceptance_status = 'pending'
    AND acceptance_note IS NULL
    AND accepted_by_subject IS NULL
    AND accepted_at IS NULL
  );

CREATE OR REPLACE FUNCTION app.reject_project_artifact_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $function$
BEGIN
  RAISE EXCEPTION 'project_artifacts is append-only; % is not permitted', TG_OP
    USING ERRCODE = '55000';
END;
$function$;
REVOKE ALL ON FUNCTION app.reject_project_artifact_mutation() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reject_project_artifact_mutation() TO ed_table_owner;
CREATE TRIGGER project_artifacts_reject_row_mutation
  BEFORE UPDATE OR DELETE ON app.project_artifacts
  FOR EACH ROW EXECUTE FUNCTION app.reject_project_artifact_mutation();
CREATE TRIGGER project_artifacts_reject_truncate
  BEFORE TRUNCATE ON app.project_artifacts
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_project_artifact_mutation();
ALTER TABLE app.project_artifacts
  ENABLE ALWAYS TRIGGER project_artifacts_reject_row_mutation;
ALTER TABLE app.project_artifacts
  ENABLE ALWAYS TRIGGER project_artifacts_reject_truncate;

GRANT SELECT, INSERT ON app.project_artifacts TO ed_runtime;
REVOKE UPDATE, DELETE, TRUNCATE ON app.project_artifacts FROM ed_runtime, PUBLIC;
REVOKE CREATE ON SCHEMA app FROM ed_table_owner;

INSERT INTO app.schema_migrations(migration_id)
VALUES ('0026_project_artifacts_registry')
ON CONFLICT (migration_id) DO NOTHING;

RESET ROLE;
COMMIT;
 AND length(artifact_name) <= 80),
  version integer NOT NULL CHECK (version BETWEEN 1 AND 2147483647),
  filename text NOT NULL CHECK (
    length(filename) BETWEEN 1 AND 180
    AND filename = btrim(filename)
    AND filename NOT IN ('.','..')
    AND filename !~ '[/\\\\[:cntrl:]]'
  ),
  media_type text NOT NULL CHECK (
    length(media_type) BETWEEN 3 AND 127
    AND media_type ~ '^[a-z0-9][a-z0-9!#$&^_.+-]*/[a-z0-9][a-z0-9!#$&^_.+-]*$'
  ),
  byte_size bigint NOT NULL CHECK (byte_size BETWEEN 1 AND 25000000),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_provider text NOT NULL DEFAULT 'neon_object_storage'
    CHECK (storage_provider = 'neon_object_storage'),
  storage_bucket text NOT NULL DEFAULT 'engineering-workspaces'
    CHECK (storage_bucket = 'engineering-workspaces'),
  storage_object_key text NOT NULL CHECK (length(storage_object_key) <= 1024),
  source_commit text CHECK (source_commit IS NULL OR source_commit ~ '^[0-9a-f]{40}$'),
  source_snapshot_sha256 text CHECK (source_snapshot_sha256 IS NULL OR source_snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  producing_lane text NOT NULL CHECK (producing_lane IN (
    'apprentice','nova-chat','nova-coding','specialist','local-worker'
  )),
  validation_evidence jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(validation_evidence) = 'array' AND octet_length(validation_evidence::text) <= 32768),
  acceptance_status text NOT NULL DEFAULT 'pending'
    CHECK (acceptance_status IN ('pending','passed','failed','accepted_with_exception')),
  acceptance_note text,
  accepted_by_subject text,
  accepted_at timestamptz,
  created_by_subject text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, orchestration_id, artifact_name, version),
  UNIQUE (tenant_id, workspace_id, id),
  FOREIGN KEY (tenant_id, workspace_id, orchestration_id)
    REFERENCES app.agent_orchestrations(tenant_id, workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, workspace_id, orchestration_id, task_id)
    REFERENCES app.agent_tasks(tenant_id, workspace_id, orchestration_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_subject)
    REFERENCES app.tenant_memberships(tenant_id, user_subject) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, accepted_by_subject)
    REFERENCES app.tenant_memberships(tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (storage_object_key =
    'tenants/' || tenant_id::text || '/workspaces/' || workspace_id::text ||
    '/artifacts/' || orchestration_id::text || '/' || id::text ||
    '/v' || version::text || '/' || sha256 || '.artifact'),
  CHECK (
    (acceptance_status = 'accepted_with_exception'
      AND acceptance_note IS NOT NULL AND length(acceptance_note) BETWEEN 1 AND 2000
      AND accepted_by_subject IS NOT NULL AND accepted_at IS NOT NULL)
    OR
    (acceptance_status <> 'accepted_with_exception'
      AND acceptance_note IS NULL AND accepted_by_subject IS NULL AND accepted_at IS NULL)
  )
);

ALTER TABLE app.project_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.project_artifacts FORCE ROW LEVEL SECURITY;
CREATE POLICY ed_table_owner_all ON app.project_artifacts
  FOR ALL TO ed_table_owner USING (true) WITH CHECK (true);
CREATE POLICY ed_runtime_project_artifacts_read ON app.project_artifacts
  FOR SELECT TO ed_runtime
  USING (app_private.context_allows_workspace_read(tenant_id, workspace_id));
CREATE POLICY ed_runtime_project_artifacts_insert ON app.project_artifacts
  FOR INSERT TO ed_runtime
  WITH CHECK (app_private.context_allows_workspace(tenant_id, workspace_id));

CREATE OR REPLACE FUNCTION app.reject_project_artifact_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $function$
BEGIN
  RAISE EXCEPTION 'project_artifacts is append-only; % is not permitted', TG_OP
    USING ERRCODE = '55000';
END;
$function$;
REVOKE ALL ON FUNCTION app.reject_project_artifact_mutation() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reject_project_artifact_mutation() TO ed_table_owner;
CREATE TRIGGER project_artifacts_reject_row_mutation
  BEFORE UPDATE OR DELETE ON app.project_artifacts
  FOR EACH ROW EXECUTE FUNCTION app.reject_project_artifact_mutation();
CREATE TRIGGER project_artifacts_reject_truncate
  BEFORE TRUNCATE ON app.project_artifacts
  FOR EACH STATEMENT EXECUTE FUNCTION app.reject_project_artifact_mutation();
ALTER TABLE app.project_artifacts
  ENABLE ALWAYS TRIGGER project_artifacts_reject_row_mutation;
ALTER TABLE app.project_artifacts
  ENABLE ALWAYS TRIGGER project_artifacts_reject_truncate;

GRANT SELECT, INSERT ON app.project_artifacts TO ed_runtime;
REVOKE UPDATE, DELETE, TRUNCATE ON app.project_artifacts FROM ed_runtime, PUBLIC;
REVOKE CREATE ON SCHEMA app FROM ed_table_owner;

INSERT INTO app.schema_migrations(migration_id)
VALUES ('0026_project_artifacts_registry')
ON CONFLICT (migration_id) DO NOTHING;

RESET ROLE;
COMMIT;
