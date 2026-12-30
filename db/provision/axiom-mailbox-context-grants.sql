-- Run as a privileged database administrator after migration 0014 and
-- before Axiom operator-control migrations. The helper exposes only a boolean-
-- gated verified operator subject to the isolated Axiom mailbox owner role.
BEGIN;

CREATE OR REPLACE FUNCTION app_private.verified_axiom_operator_subject(
  target_tenant uuid,
  target_workspace uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private, pg_temp
AS $function$
DECLARE
  claims jsonb;
  subject_value text;
  membership_role text;
BEGIN
  claims := app_private.verified_context();
  IF claims IS NULL
     OR claims->>'kind' IS DISTINCT FROM 'tenant'
     OR claims->>'tenant' IS DISTINCT FROM target_tenant::text
     OR claims->>'workspace' IS DISTINCT FROM target_workspace::text THEN
    RETURN NULL;
  END IF;

  subject_value := claims->>'sub';
  IF subject_value IS NULL OR length(subject_value) NOT BETWEEN 1 AND 255 THEN
    RETURN NULL;
  END IF;

  -- Canonical lifecycle lock order: tenant, workspace, membership.
  PERFORM 1
  FROM app.tenants
  WHERE id = target_tenant AND status = 'active'
  FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  PERFORM 1
  FROM app.workspaces
  WHERE tenant_id = target_tenant
    AND id = target_workspace
    AND status = 'active'
  FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT membership.role
  INTO membership_role
  FROM app.tenant_memberships AS membership
  WHERE membership.tenant_id = target_tenant
    AND membership.user_subject = subject_value
    AND membership.status = 'active'
  FOR SHARE;
  IF NOT FOUND OR membership_role NOT IN ('owner', 'admin') THEN
    RETURN NULL;
  END IF;

  RETURN subject_value;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$function$;

ALTER FUNCTION app_private.verified_axiom_operator_subject(uuid, uuid)
  OWNER TO ed_context_verifier;
ALTER FUNCTION app_private.verified_axiom_operator_subject(uuid, uuid)
  SET search_path = pg_catalog, app_private, pg_temp;

REVOKE ALL ON FUNCTION app_private.verified_axiom_operator_subject(uuid, uuid)
  FROM PUBLIC, ed_runtime, ed_axiom_login, ed_nova_mailbox_login;
GRANT USAGE ON SCHEMA app_private TO ed_axiom_mailbox_owner;
GRANT EXECUTE ON FUNCTION app_private.verified_axiom_operator_subject(uuid, uuid)
  TO ed_axiom_mailbox_owner;

COMMIT;
