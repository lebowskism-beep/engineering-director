-- Narrow bridge from a server-signed human workspace context to Axiom operator authorization.
-- This function reveals only the verified subject for an active owner/admin.
BEGIN;

SET ROLE ed_context_verifier;

CREATE OR REPLACE FUNCTION app_private.require_axiom_workspace_operator()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private, pg_temp
AS $require_axiom_workspace_operator$
DECLARE
  claims jsonb;
  verified_subject text;
  allowed boolean;
BEGIN
  claims := app_private.verified_context();
  IF claims IS NULL
     OR claims->>'kind' IS DISTINCT FROM 'tenant'
     OR claims->>'tenant' IS NULL
     OR claims->>'workspace' IS NULL
     OR claims->>'sub' IS NULL THEN
    RETURN NULL;
  END IF;

  verified_subject := claims->>'sub';
  SELECT true INTO allowed
  FROM app.tenant_memberships AS membership
  INNER JOIN app.tenants AS tenant
    ON tenant.id = membership.tenant_id
  INNER JOIN app.workspaces AS workspace
    ON workspace.tenant_id = membership.tenant_id
  WHERE membership.tenant_id = (claims->>'tenant')::uuid
    AND workspace.id = (claims->>'workspace')::uuid
    AND membership.user_subject = verified_subject
    AND membership.status = 'active'
    AND membership.role IN ('owner', 'admin')
    AND tenant.status = 'active'
    AND workspace.status = 'active'
  FOR SHARE OF membership, tenant, workspace;

  IF NOT COALESCE(allowed, false) THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'subject', verified_subject,
    'tenantId', claims->>'tenant',
    'workspaceId', claims->>'workspace'
  );
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$require_axiom_workspace_operator$;

REVOKE ALL ON FUNCTION app_private.require_axiom_workspace_operator()
  FROM PUBLIC, ed_runtime, ed_axiom_runtime, ed_axiom_login,
       ed_nova_mailbox_runtime, ed_nova_mailbox_login;

GRANT USAGE ON SCHEMA app_private TO ed_axiom_mailbox_owner;
GRANT EXECUTE ON FUNCTION app_private.require_axiom_workspace_operator()
  TO ed_axiom_mailbox_owner;

RESET ROLE;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0040_axiom_operator_authorization')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
