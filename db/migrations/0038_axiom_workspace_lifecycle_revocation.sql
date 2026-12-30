-- Atomically revoke Axiom mailbox grants when their tenant/workspace is suspended or deleted.
BEGIN;

GRANT ed_axiom_mailbox_owner TO CURRENT_USER;
SET ROLE ed_axiom_mailbox_owner;

CREATE FUNCTION axiom_private.revoke_workspace_grant_mailbox_state(p_grant_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, pg_temp
AS $revoke_workspace_grant_mailbox_state$
BEGIN
  UPDATE axiom_private.workspace_grants
  SET status = 'revoked',
      revoked_at = COALESCE(revoked_at, clock_timestamp())
  WHERE grant_id = p_grant_id
    AND status = 'active';

  -- Preserve the global mailbox row-lock order: grant -> message -> delivery.
  UPDATE axiom_private.messages
  SET status = 'cancelled',
      updated_at = clock_timestamp()
  WHERE grant_id = p_grant_id
    AND status IN ('pending', 'claimed');

  UPDATE axiom_private.deliveries
  SET status = 'cancelled',
      lease_token_sha256 = NULL,
      lease_expires_at = NULL,
      completed_at = clock_timestamp()
  WHERE grant_id = p_grant_id
    AND status IN ('pending', 'leased');
END;
$revoke_workspace_grant_mailbox_state$;

CREATE FUNCTION axiom_private.revoke_axiom_grants_after_workspace_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, pg_temp
AS $workspace_update_revoke$
DECLARE
  grant_value uuid;
BEGIN
  FOR grant_value IN
    SELECT workspace_grant.grant_id
    FROM axiom_private.workspace_grants AS workspace_grant
    WHERE EXISTS (
      SELECT 1
      FROM old_rows AS old_workspace
      INNER JOIN new_rows AS new_workspace
        ON new_workspace.tenant_id = old_workspace.tenant_id
       AND new_workspace.id = old_workspace.id
      WHERE old_workspace.tenant_id = workspace_grant.tenant_id
        AND old_workspace.id = workspace_grant.workspace_id
        AND old_workspace.status = 'active'
        AND new_workspace.status <> 'active'
    )
    ORDER BY workspace_grant.grant_id
    FOR UPDATE OF workspace_grant
  LOOP
    PERFORM axiom_private.revoke_workspace_grant_mailbox_state(grant_value);
  END LOOP;
  RETURN NULL;
END;
$workspace_update_revoke$;

CREATE FUNCTION axiom_private.revoke_axiom_grants_after_workspace_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, pg_temp
AS $workspace_delete_revoke$
DECLARE
  grant_value uuid;
BEGIN
  FOR grant_value IN
    SELECT workspace_grant.grant_id
    FROM axiom_private.workspace_grants AS workspace_grant
    WHERE EXISTS (
      SELECT 1
      FROM old_rows AS old_workspace
      WHERE old_workspace.tenant_id = workspace_grant.tenant_id
        AND old_workspace.id = workspace_grant.workspace_id
    )
    ORDER BY workspace_grant.grant_id
    FOR UPDATE OF workspace_grant
  LOOP
    PERFORM axiom_private.revoke_workspace_grant_mailbox_state(grant_value);
  END LOOP;
  RETURN NULL;
END;
$workspace_delete_revoke$;

CREATE FUNCTION axiom_private.revoke_axiom_grants_after_tenant_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, pg_temp
AS $tenant_update_revoke$
DECLARE
  grant_value uuid;
BEGIN
  FOR grant_value IN
    SELECT workspace_grant.grant_id
    FROM axiom_private.workspace_grants AS workspace_grant
    WHERE EXISTS (
      SELECT 1
      FROM old_rows AS old_tenant
      INNER JOIN new_rows AS new_tenant ON new_tenant.id = old_tenant.id
      WHERE old_tenant.id = workspace_grant.tenant_id
        AND old_tenant.status = 'active'
        AND new_tenant.status <> 'active'
    )
    ORDER BY workspace_grant.grant_id
    FOR UPDATE OF workspace_grant
  LOOP
    PERFORM axiom_private.revoke_workspace_grant_mailbox_state(grant_value);
  END LOOP;
  RETURN NULL;
END;
$tenant_update_revoke$;

CREATE FUNCTION axiom_private.revoke_axiom_grants_after_tenant_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, pg_temp
AS $tenant_delete_revoke$
DECLARE
  grant_value uuid;
BEGIN
  FOR grant_value IN
    SELECT workspace_grant.grant_id
    FROM axiom_private.workspace_grants AS workspace_grant
    WHERE EXISTS (
      SELECT 1 FROM old_rows AS old_tenant
      WHERE old_tenant.id = workspace_grant.tenant_id
    )
    ORDER BY workspace_grant.grant_id
    FOR UPDATE OF workspace_grant
  LOOP
    PERFORM axiom_private.revoke_workspace_grant_mailbox_state(grant_value);
  END LOOP;
  RETURN NULL;
END;
$tenant_delete_revoke$;

REVOKE ALL ON FUNCTION axiom_private.revoke_workspace_grant_mailbox_state(uuid)
  FROM PUBLIC, ed_axiom_runtime, ed_axiom_login, ed_nova_mailbox_runtime, ed_nova_mailbox_login;
REVOKE ALL ON FUNCTION axiom_private.revoke_axiom_grants_after_workspace_update()
  FROM PUBLIC, ed_axiom_runtime, ed_axiom_login, ed_nova_mailbox_runtime, ed_nova_mailbox_login;
REVOKE ALL ON FUNCTION axiom_private.revoke_axiom_grants_after_workspace_delete()
  FROM PUBLIC, ed_axiom_runtime, ed_axiom_login, ed_nova_mailbox_runtime, ed_nova_mailbox_login;
REVOKE ALL ON FUNCTION axiom_private.revoke_axiom_grants_after_tenant_update()
  FROM PUBLIC, ed_axiom_runtime, ed_axiom_login, ed_nova_mailbox_runtime, ed_nova_mailbox_login;
REVOKE ALL ON FUNCTION axiom_private.revoke_axiom_grants_after_tenant_delete()
  FROM PUBLIC, ed_axiom_runtime, ed_axiom_login, ed_nova_mailbox_runtime, ed_nova_mailbox_login;

GRANT USAGE ON SCHEMA axiom_private TO ed_table_owner;
GRANT EXECUTE ON FUNCTION axiom_private.revoke_axiom_grants_after_workspace_update() TO ed_table_owner;
GRANT EXECUTE ON FUNCTION axiom_private.revoke_axiom_grants_after_workspace_delete() TO ed_table_owner;
GRANT EXECUTE ON FUNCTION axiom_private.revoke_axiom_grants_after_tenant_update() TO ed_table_owner;
GRANT EXECUTE ON FUNCTION axiom_private.revoke_axiom_grants_after_tenant_delete() TO ed_table_owner;

RESET ROLE;
REVOKE ed_axiom_mailbox_owner FROM CURRENT_USER;

-- Only the application table owner can attach these narrowly scoped triggers.
SET ROLE ed_table_owner;
CREATE TRIGGER workspaces_axiom_mailbox_revoke_after_update
  AFTER UPDATE ON app.workspaces
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION axiom_private.revoke_axiom_grants_after_workspace_update();

CREATE TRIGGER workspaces_axiom_mailbox_revoke_after_delete
  AFTER DELETE ON app.workspaces
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION axiom_private.revoke_axiom_grants_after_workspace_delete();

CREATE TRIGGER tenants_axiom_mailbox_revoke_after_update
  AFTER UPDATE ON app.tenants
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION axiom_private.revoke_axiom_grants_after_tenant_update();

CREATE TRIGGER tenants_axiom_mailbox_revoke_after_delete
  AFTER DELETE ON app.tenants
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT
  EXECUTE FUNCTION axiom_private.revoke_axiom_grants_after_tenant_delete();
RESET ROLE;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0038_axiom_workspace_lifecycle_revocation')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
