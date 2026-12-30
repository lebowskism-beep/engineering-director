-- User-approved, workspace-scoped permissions for verified external OAuth clients.
BEGIN;

DO $preconditions$
BEGIN
  IF NOT pg_has_role(current_user, 'ed_table_owner', 'MEMBER') THEN
    RAISE EXCEPTION 'Migration identity must be a member of ed_table_owner';
  END IF;
END;
$preconditions$;

GRANT CREATE ON SCHEMA app TO ed_table_owner;
GRANT USAGE ON SCHEMA app_private TO ed_table_owner;
SET ROLE ed_table_owner;

CREATE TABLE app.external_agent_grants (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  oauth_client_id text NOT NULL CHECK (
    length(oauth_client_id) BETWEEN 1 AND 255
    AND oauth_client_id = btrim(oauth_client_id)
    AND oauth_client_id !~ '[[:cntrl:]]'
  ),
  capabilities text[] NOT NULL CHECK (
    cardinality(capabilities) BETWEEN 1 AND 5
    AND capabilities <@ ARRAY[
      'project.read',
      'task.read',
      'artifact.read',
      'patch.submit',
      'project.control'
    ]::text[]
  ),
  granted_by_subject text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, granted_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  UNIQUE (tenant_id, workspace_id, id),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '90 days'),
  CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);

ALTER TABLE app.external_agent_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.external_agent_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY ed_table_owner_all ON app.external_agent_grants
  FOR ALL TO ed_table_owner USING (true) WITH CHECK (true);
RESET ROLE;

CREATE POLICY ed_runtime_external_agent_grants_read ON app.external_agent_grants
  FOR SELECT TO ed_runtime
  USING (app_private.context_allows_workspace_read(tenant_id, workspace_id));

CREATE POLICY ed_runtime_external_agent_grants_insert ON app.external_agent_grants
  FOR INSERT TO ed_runtime
  WITH CHECK (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(granted_by_subject)
    AND revoked_at IS NULL
    AND expires_at > now()
    AND EXISTS (
      SELECT 1 FROM app.tenant_memberships AS membership
      WHERE membership.tenant_id = external_agent_grants.tenant_id
        AND membership.user_subject = external_agent_grants.granted_by_subject
        AND membership.status = 'active'
    )
    AND EXISTS (
      SELECT 1 FROM app.workspaces AS workspace
      WHERE workspace.tenant_id = external_agent_grants.tenant_id
        AND workspace.id = external_agent_grants.workspace_id
        AND workspace.status = 'active'
    )
  );

CREATE POLICY ed_runtime_external_agent_grants_revoke ON app.external_agent_grants
  FOR UPDATE TO ed_runtime
  USING (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(granted_by_subject)
    AND revoked_at IS NULL
  )
  WITH CHECK (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(granted_by_subject)
    AND revoked_at IS NOT NULL
  );

CREATE OR REPLACE FUNCTION app.enforce_external_agent_grant_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app, pg_temp
AS $function$
DECLARE
  distinct_capabilities integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
       OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
       OR NEW.oauth_client_id IS DISTINCT FROM OLD.oauth_client_id
       OR NEW.capabilities IS DISTINCT FROM OLD.capabilities
       OR NEW.granted_by_subject IS DISTINCT FROM OLD.granted_by_subject
       OR NEW.created_at IS DISTINCT FROM OLD.created_at
       OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
       OR OLD.revoked_at IS NOT NULL
       OR NEW.revoked_at IS NULL
       OR NEW.revoked_at < OLD.created_at THEN
      RAISE EXCEPTION 'external-agent grant is immutable and may only be revoked once'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  SELECT count(DISTINCT capability)
    INTO distinct_capabilities
    FROM unnest(NEW.capabilities) AS capability;
  IF distinct_capabilities <> cardinality(NEW.capabilities) THEN
    RAISE EXCEPTION 'external-agent grant capabilities must be unique'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION app.enforce_external_agent_grant_state() FROM PUBLIC;
CREATE TRIGGER external_agent_grants_enforce_state
  BEFORE INSERT OR UPDATE ON app.external_agent_grants
  FOR EACH ROW EXECUTE FUNCTION app.enforce_external_agent_grant_state();

CREATE INDEX external_agent_grants_active_lookup_idx
  ON app.external_agent_grants
    (tenant_id, workspace_id, oauth_client_id, granted_by_subject, expires_at)
  WHERE revoked_at IS NULL;

REVOKE ALL ON app.external_agent_grants FROM PUBLIC, ed_runtime;
GRANT SELECT, INSERT ON app.external_agent_grants TO ed_runtime;
GRANT UPDATE (revoked_at) ON app.external_agent_grants TO ed_runtime;
GRANT CREATE ON SCHEMA app TO ed_table_owner;
REVOKE CREATE ON SCHEMA app FROM ed_table_owner;
REVOKE USAGE ON SCHEMA app_private FROM ed_table_owner;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0029_external_agent_grants')
ON CONFLICT (migration_id) DO NOTHING;

RESET ROLE;
COMMIT;
