-- Enforce signed subject, tenant, workspace, and service scopes on the real
-- application schema. This migration must be applied only after the application
-- callsites use explicit signed transaction contexts.
BEGIN;

DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ed_runtime') THEN
    CREATE ROLE ed_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ed_table_owner') THEN
    CREATE ROLE ed_table_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ed_context_verifier') THEN
    CREATE ROLE ed_context_verifier NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ed_context_key_owner') THEN
    CREATE ROLE ed_context_key_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ed_function_owner') THEN
    CREATE ROLE ed_function_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ed_runtime_login') THEN
    CREATE ROLE ed_runtime_login LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ed_worker_runtime') THEN
    CREATE ROLE ed_worker_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ed_worker_login') THEN
    CREATE ROLE ed_worker_login LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END;
$roles$;

-- A restricted CREATEROLE migration identity cannot change SUPERUSER,
-- CREATEDB, or BYPASSRLS on existing roles. CREATE ROLE above sets safe values
-- for new roles; existing roles must already satisfy this precondition.
DO $role_preconditions$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_roles
    WHERE rolname IN (
      'ed_runtime',
      'ed_table_owner',
      'ed_context_verifier',
      'ed_context_key_owner',
      'ed_function_owner',
      'ed_runtime_login',
      'ed_worker_runtime',
      'ed_worker_login'
    )
      AND (rolsuper OR rolcreatedb OR rolbypassrls OR rolreplication)
  ) THEN
    RAISE EXCEPTION
      'Existing tenant-boundary roles must be non-superuser, NOCREATEDB, and NOBYPASSRLS before migration';
  END IF;
END;
$role_preconditions$;

-- CREATEROLE can safely manage login and inheritance attributes on roles it
-- created, but it cannot grant itself stronger database/RLS attributes.
ALTER ROLE ed_runtime NOLOGIN NOCREATEROLE NOINHERIT;
ALTER ROLE ed_table_owner NOLOGIN NOCREATEROLE NOINHERIT;
ALTER ROLE ed_context_verifier NOLOGIN NOCREATEROLE NOINHERIT;
ALTER ROLE ed_context_key_owner NOLOGIN NOCREATEROLE NOINHERIT;
ALTER ROLE ed_function_owner NOLOGIN NOCREATEROLE NOINHERIT;
ALTER ROLE ed_runtime_login LOGIN INHERIT NOCREATEROLE;
ALTER ROLE ed_worker_runtime NOLOGIN NOCREATEROLE NOINHERIT;
ALTER ROLE ed_worker_login LOGIN INHERIT NOCREATEROLE;
GRANT ed_runtime TO ed_runtime_login;
GRANT ed_worker_runtime TO ed_worker_login;

-- The migration identity is intentionally privileged and separate from the
-- runtime group. The application runtime must never receive these memberships.
GRANT ed_table_owner TO CURRENT_USER;
GRANT ed_context_verifier TO CURRENT_USER;
GRANT ed_context_key_owner TO CURRENT_USER;
GRANT ed_function_owner TO CURRENT_USER;

-- PostgreSQL requires temporary database CREATE on the new owner for schema
-- ownership transfers, and schema CREATE on the target for function/table
-- ownership transfers. The migration identity must own (or be a member of the
-- current owner of) any pre-existing private/key schema before transferring it.
DO $temporary_database_create$
BEGIN
  EXECUTE format(
    'GRANT CREATE ON DATABASE %I TO ed_table_owner, ed_context_verifier, ed_context_key_owner',
    current_database()
  );
END;
$temporary_database_create$;
GRANT CREATE ON SCHEMA app TO ed_function_owner, ed_table_owner;

CREATE SCHEMA IF NOT EXISTS app_private AUTHORIZATION ed_context_verifier;
ALTER SCHEMA app_private OWNER TO ed_context_verifier;
CREATE SCHEMA IF NOT EXISTS app_keys AUTHORIZATION ed_context_key_owner;
ALTER SCHEMA app_keys OWNER TO ed_context_key_owner;

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA app_private;

CREATE TABLE IF NOT EXISTS app_keys.context_signing_keys (
  key_id text PRIMARY KEY CHECK (key_id ~ '^[A-Za-z0-9._-]{1,64}$'),
  signing_key bytea NOT NULL CHECK (octet_length(signing_key) >= 32),
  key_status text NOT NULL CHECK (key_status IN ('active', 'previous', 'retired')),
  valid_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (
    (key_status = 'active' AND valid_until IS NULL)
    OR (key_status = 'previous' AND valid_until IS NOT NULL)
    OR key_status = 'retired'
  )
);
CREATE UNIQUE INDEX context_signing_keys_one_active
  ON app_keys.context_signing_keys ((key_status))
  WHERE key_status = 'active';
CREATE UNIQUE INDEX context_signing_keys_one_previous
  ON app_keys.context_signing_keys ((key_status))
  WHERE key_status = 'previous';
ALTER TABLE app_keys.context_signing_keys OWNER TO ed_context_key_owner;
REVOKE ALL ON SCHEMA app_keys FROM PUBLIC;
REVOKE ALL ON app_keys.context_signing_keys FROM PUBLIC;
GRANT USAGE ON SCHEMA app_keys TO ed_context_verifier, ed_context_key_owner;
GRANT SELECT ON app_keys.context_signing_keys TO ed_context_verifier;

REVOKE ALL ON SCHEMA app_private FROM PUBLIC;
GRANT USAGE ON SCHEMA app_private TO ed_runtime, ed_context_verifier;
REVOKE CREATE ON SCHEMA app_private FROM PUBLIC, ed_runtime;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_private FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.hmac(bytea, bytea, text) TO ed_context_verifier;

-- Verify the exact signed bytes. The runtime can set transaction-local GUCs,
-- but it cannot read or change the key table. A forged, expired, malformed,
-- wrong-audience, or unknown-key envelope returns NULL and therefore denies.
CREATE OR REPLACE FUNCTION app_private.verified_context()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private, pg_temp
AS $function$
DECLARE
  payload_text text;
  signature_text text;
  claims jsonb;
  key_material bytea;
  expected_mac bytea;
  supplied_mac bytea;
  mismatch integer := 0;
  byte_index integer;
  issued_at bigint;
  expires_at bigint;
  context_kind text;
  subject_value text;
BEGIN
  payload_text := nullif(current_setting('app.context_payload', true), '');
  signature_text := nullif(current_setting('app.context_signature', true), '');
  IF payload_text IS NULL OR signature_text IS NULL
     OR octet_length(payload_text) > 2048
     OR signature_text !~ '^[0-9a-f]{64}$' THEN
    RETURN NULL;
  END IF;

  BEGIN
    claims := payload_text::jsonb;
  EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
  END;

  IF jsonb_typeof(claims) IS DISTINCT FROM 'object'
     OR claims->>'kid' IS NULL
     OR claims->>'kid' !~ '^[A-Za-z0-9._-]{1,64}$' THEN
    RETURN NULL;
  END IF;

  SELECT signing_key INTO key_material
  FROM app_keys.context_signing_keys
  WHERE key_id = claims->>'kid'
    AND key_status IN ('active', 'previous')
    AND (valid_until IS NULL OR valid_until > statement_timestamp());

  IF key_material IS NULL THEN
    RETURN NULL;
  END IF;

  expected_mac := app_private.hmac(
    convert_to(payload_text, 'UTF8'),
    key_material,
    'sha256'
  );
  supplied_mac := decode(signature_text, 'hex');
  IF octet_length(expected_mac) <> 32 OR octet_length(supplied_mac) <> 32 THEN
    RETURN NULL;
  END IF;

  FOR byte_index IN 0..31 LOOP
    mismatch := mismatch | (
      get_byte(expected_mac, byte_index) # get_byte(supplied_mac, byte_index)
    );
  END LOOP;
  IF mismatch <> 0 THEN
    RETURN NULL;
  END IF;

  IF claims->>'v' IS DISTINCT FROM '1'
     OR claims->>'aud' IS DISTINCT FROM 'engineering-director-db'
     OR claims->>'nonce' IS NULL
     OR length(claims->>'nonce') NOT BETWEEN 1 AND 64 THEN
    RETURN NULL;
  END IF;

  context_kind := claims->>'kind';
  subject_value := claims->>'sub';
  IF context_kind NOT IN ('subject', 'bootstrap', 'tenant')
     OR subject_value IS NULL
     OR length(subject_value) NOT BETWEEN 1 AND 255
     OR subject_value ~ '[[:cntrl:]]'
     OR claims->>'service' IS NOT NULL THEN
    RETURN NULL;
  END IF;

  IF context_kind = 'tenant' THEN
    IF claims->>'tenant' IS NULL
       OR claims->>'tenant' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$'
       OR (
         claims->>'workspace' IS NOT NULL
         AND claims->>'workspace' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$'
       )
       OR (claims->>'purpose' IS NOT NULL AND claims->>'purpose' <> 'archive') THEN
      RETURN NULL;
    END IF;
  ELSE
    IF claims->>'tenant' IS NOT NULL OR claims->>'workspace' IS NOT NULL OR claims->>'purpose' IS NOT NULL THEN
      RETURN NULL;
    END IF;
  END IF;

  issued_at := (claims->>'iat')::bigint;
  expires_at := (claims->>'exp')::bigint;
  IF issued_at IS NULL OR expires_at IS NULL
     OR issued_at > extract(epoch FROM statement_timestamp())::bigint + 30
     OR expires_at <= extract(epoch FROM statement_timestamp())::bigint
     OR expires_at <= issued_at
     OR expires_at - issued_at > 300 THEN
    RETURN NULL;
  END IF;

  RETURN claims;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION app_private.context_has_active_membership(
  target_tenant uuid,
  target_subject text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private, pg_temp
AS $function$
DECLARE
  allowed boolean;
BEGIN
  SELECT true INTO allowed
  FROM app.tenant_memberships AS membership
  INNER JOIN app.tenants AS tenant ON tenant.id = membership.tenant_id
  WHERE membership.tenant_id = target_tenant
    AND membership.user_subject = target_subject
    AND membership.status = 'active'
    AND tenant.status = 'active'
  FOR SHARE OF membership, tenant;
  RETURN COALESCE(allowed, false);
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$function$;

CREATE OR REPLACE FUNCTION app_private.context_allows_tenant(target_tenant uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private, pg_temp
AS $function$
DECLARE claims jsonb;
BEGIN
  claims := app_private.verified_context();
  RETURN claims IS NOT NULL
    AND claims->>'kind' = 'tenant'
    AND claims->>'tenant' = target_tenant::text
    AND app_private.context_has_active_membership(target_tenant, claims->>'sub');
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$function$;

CREATE OR REPLACE FUNCTION app_private.context_allows_tenant_directory(target_tenant uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private, pg_temp
AS $function$
DECLARE claims jsonb;
BEGIN
  claims := app_private.verified_context();
  IF claims IS NULL OR claims->>'kind' NOT IN ('subject', 'bootstrap', 'tenant') THEN
    RETURN false;
  END IF;
  IF claims->>'kind' = 'tenant' AND claims->>'tenant' <> target_tenant::text THEN
    RETURN false;
  END IF;
  RETURN app_private.context_has_active_membership(target_tenant, claims->>'sub');
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$function$;

CREATE OR REPLACE FUNCTION app_private.context_allows_workspace(
  target_tenant uuid,
  target_workspace uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private, pg_temp
AS $function$
DECLARE claims jsonb; active_workspace boolean;
BEGIN
  claims := app_private.verified_context();
  IF claims IS NULL
     OR claims->>'kind' <> 'tenant'
     OR claims->>'tenant' <> target_tenant::text
     OR claims->>'workspace' IS NULL
     OR claims->>'workspace' <> target_workspace::text
     OR NOT app_private.context_has_active_membership(target_tenant, claims->>'sub') THEN
    RETURN false;
  END IF;

  SELECT true INTO active_workspace
  FROM app.workspaces AS workspace
  WHERE workspace.tenant_id = target_tenant
    AND workspace.id = target_workspace
    AND workspace.status = 'active'
  FOR SHARE;
  RETURN COALESCE(active_workspace, false);
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$function$;

-- Archive-purpose contexts may read quarantined workspace data to verify
-- that no durable work remains, but cannot write child records.
CREATE OR REPLACE FUNCTION app_private.context_allows_workspace_read(
  target_tenant uuid,
  target_workspace uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private, pg_temp
AS $function$
DECLARE claims jsonb; allowed boolean;
BEGIN
  claims := app_private.verified_context();
  IF claims IS NULL
     OR claims->>'kind' <> 'tenant'
     OR claims->>'tenant' <> target_tenant::text
     OR claims->>'workspace' IS NULL
     OR claims->>'workspace' <> target_workspace::text
     OR NOT app_private.context_has_active_membership(target_tenant, claims->>'sub') THEN
    RETURN false;
  END IF;

  SELECT true INTO allowed
  FROM app.workspaces AS workspace
  WHERE workspace.tenant_id = target_tenant
    AND workspace.id = target_workspace
    AND (
      workspace.status = 'active'
      OR (workspace.status = 'quarantined' AND claims->>'purpose' = 'archive')
    )
  FOR SHARE;
  RETURN COALESCE(allowed, false);
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$function$;

-- Tenant-scoped transactions may list workspace directory rows, but they
-- cannot access child data without an explicit workspace claim.
CREATE OR REPLACE FUNCTION app_private.context_allows_workspace_directory(
  target_tenant uuid,
  target_workspace uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private, pg_temp
AS $function$
DECLARE claims jsonb;
BEGIN
  claims := app_private.verified_context();
  RETURN claims IS NOT NULL
    AND claims->>'kind' = 'tenant'
    AND claims->>'tenant' = target_tenant::text
    AND (claims->>'workspace' IS NULL OR claims->>'workspace' = target_workspace::text)
    AND app_private.context_has_active_membership(target_tenant, claims->>'sub');
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$function$;

-- Workspace creation happens before the new workspace exists, so its insert
-- policy checks only the signed tenant membership and optional ID binding.
CREATE OR REPLACE FUNCTION app_private.context_allows_workspace_insert(
  target_tenant uuid,
  target_workspace uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private, pg_temp
AS $function$
DECLARE claims jsonb;
BEGIN
  claims := app_private.verified_context();
  RETURN claims IS NOT NULL
    AND claims->>'kind' = 'tenant'
    AND claims->>'tenant' = target_tenant::text
    AND (claims->>'workspace' IS NULL OR claims->>'workspace' = target_workspace::text)
    AND app_private.context_has_active_membership(target_tenant, claims->>'sub');
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$function$;

-- UPDATE must be authorized against the signed workspace identity, but must
-- permit the row to transition from active to archived/quarantined.
CREATE OR REPLACE FUNCTION app_private.context_allows_workspace_update(
  target_tenant uuid,
  target_workspace uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private, pg_temp
AS $function$
DECLARE claims jsonb;
BEGIN
  claims := app_private.verified_context();
  RETURN claims IS NOT NULL
    AND claims->>'kind' = 'tenant'
    AND claims->>'tenant' = target_tenant::text
    AND claims->>'workspace' = target_workspace::text
    AND app_private.context_has_active_membership(target_tenant, claims->>'sub');
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$function$;

CREATE OR REPLACE FUNCTION app_private.context_allows_subject(target_subject text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private, pg_temp
AS $function$
DECLARE claims jsonb;
BEGIN
  claims := app_private.verified_context();
  RETURN claims IS NOT NULL
    AND claims->>'kind' IN ('subject', 'bootstrap', 'tenant')
    AND claims->>'sub' = target_subject;
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$function$;

CREATE OR REPLACE FUNCTION app_private.context_allows_bootstrap()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private, pg_temp
AS $function$
DECLARE claims jsonb;
BEGIN
  claims := app_private.verified_context();
  RETURN claims IS NOT NULL AND claims->>'kind' = 'bootstrap';
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$function$;

CREATE OR REPLACE FUNCTION app_private.context_allows_bootstrap_subject(target_subject text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private, pg_temp
AS $function$
DECLARE claims jsonb;
BEGIN
  claims := app_private.verified_context();
  RETURN claims IS NOT NULL
    AND claims->>'kind' = 'bootstrap'
    AND claims->>'sub' = target_subject;
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$function$;

CREATE OR REPLACE FUNCTION app_private.context_allows_membership(
  target_tenant uuid,
  target_subject text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private, pg_temp
AS $function$
DECLARE claims jsonb;
BEGIN
  claims := app_private.verified_context();
  RETURN claims IS NOT NULL
    AND claims->>'kind' IN ('subject', 'bootstrap', 'tenant')
    AND claims->>'sub' = target_subject
    AND (
      claims->>'kind' <> 'tenant'
      OR claims->>'tenant' = target_tenant::text
    );
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$function$;

CREATE OR REPLACE FUNCTION app_private.context_allows_bootstrap_tenant(
  target_tenant uuid,
  target_subject text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private, pg_temp
AS $function$
DECLARE claims jsonb;
BEGIN
  claims := app_private.verified_context();
  RETURN claims IS NOT NULL
    AND claims->>'kind' = 'bootstrap'
    AND claims->>'sub' = target_subject
    AND app_private.context_has_active_membership(target_tenant, target_subject);
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$function$;

CREATE OR REPLACE FUNCTION app_private.context_allows_tenant_user(
  target_tenant uuid,
  target_subject text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private, pg_temp
AS $function$
DECLARE claims jsonb;
BEGIN
  claims := app_private.verified_context();
  RETURN claims IS NOT NULL
    AND claims->>'kind' = 'tenant'
    AND claims->>'sub' = target_subject
    AND app_private.context_allows_tenant(target_tenant);
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$function$;

CREATE OR REPLACE FUNCTION app_private.context_allows_quota(
  target_tenant uuid,
  target_subject text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private, pg_temp
AS $function$
DECLARE claims jsonb;
BEGIN
  claims := app_private.verified_context();
  RETURN claims IS NOT NULL
    AND claims->>'kind' = 'tenant'
    AND claims->>'sub' = target_subject
    AND app_private.context_allows_tenant(target_tenant);
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$function$;

CREATE OR REPLACE FUNCTION app_private.context_allows_sprites_session(
  target_tenant uuid,
  target_session text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app_private, pg_temp
AS $function$
DECLARE
  claims jsonb;
  allowed boolean;
BEGIN
  claims := app_private.verified_context();
  IF claims IS NULL THEN
    RETURN false;
  END IF;

  IF claims->>'kind' <> 'tenant'
     OR claims->>'tenant' <> target_tenant::text
     OR NOT app_private.context_has_active_membership(target_tenant, claims->>'sub') THEN
    RETURN false;
  END IF;

  SELECT true INTO allowed
  FROM app.agent_sessions AS session
  WHERE session.tenant_id = target_tenant
    AND session.eve_session_id = target_session
    AND session.created_by_subject = claims->>'sub'
    AND (
      claims->>'workspace' IS NULL
      OR session.workspace_id = (claims->>'workspace')::uuid
    )
  FOR SHARE;

  RETURN COALESCE(allowed, false);
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$function$;

-- All verifier functions are owned by a non-login role with read-only access
-- to keys and narrowly scoped row-lock privileges on authorization records.
ALTER FUNCTION app_private.verified_context() OWNER TO ed_context_verifier;
ALTER FUNCTION app_private.context_has_active_membership(uuid, text) OWNER TO ed_context_verifier;
ALTER FUNCTION app_private.context_allows_tenant(uuid) OWNER TO ed_context_verifier;
ALTER FUNCTION app_private.context_allows_tenant_directory(uuid) OWNER TO ed_context_verifier;
ALTER FUNCTION app_private.context_allows_workspace(uuid, uuid) OWNER TO ed_context_verifier;
ALTER FUNCTION app_private.context_allows_workspace_read(uuid, uuid) OWNER TO ed_context_verifier;
ALTER FUNCTION app_private.context_allows_workspace_directory(uuid, uuid) OWNER TO ed_context_verifier;
ALTER FUNCTION app_private.context_allows_workspace_insert(uuid, uuid) OWNER TO ed_context_verifier;
ALTER FUNCTION app_private.context_allows_workspace_update(uuid, uuid) OWNER TO ed_context_verifier;
ALTER FUNCTION app_private.context_allows_subject(text) OWNER TO ed_context_verifier;
ALTER FUNCTION app_private.context_allows_bootstrap() OWNER TO ed_context_verifier;
ALTER FUNCTION app_private.context_allows_bootstrap_subject(text) OWNER TO ed_context_verifier;
ALTER FUNCTION app_private.context_allows_membership(uuid, text) OWNER TO ed_context_verifier;
ALTER FUNCTION app_private.context_allows_bootstrap_tenant(uuid, text) OWNER TO ed_context_verifier;
ALTER FUNCTION app_private.context_allows_tenant_user(uuid, text) OWNER TO ed_context_verifier;
ALTER FUNCTION app_private.context_allows_quota(uuid, text) OWNER TO ed_context_verifier;
ALTER FUNCTION app_private.context_allows_sprites_session(uuid, text) OWNER TO ed_context_verifier;

REVOKE ALL ON FUNCTION app_private.verified_context() FROM PUBLIC, ed_runtime;
REVOKE ALL ON FUNCTION app_private.context_has_active_membership(uuid, text) FROM PUBLIC, ed_runtime;
REVOKE ALL ON FUNCTION app_private.context_allows_tenant(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.context_allows_tenant_directory(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.context_allows_workspace(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.context_allows_workspace_read(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.context_allows_workspace_directory(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.context_allows_workspace_insert(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.context_allows_workspace_update(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.context_allows_subject(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.context_allows_bootstrap() FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.context_allows_bootstrap_subject(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.context_allows_membership(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.context_allows_bootstrap_tenant(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.context_allows_tenant_user(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.context_allows_quota(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.context_allows_sprites_session(uuid, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app_private.verified_context() TO ed_context_verifier;
GRANT EXECUTE ON FUNCTION app_private.context_has_active_membership(uuid, text) TO ed_context_verifier;
GRANT EXECUTE ON FUNCTION app_private.context_allows_tenant(uuid) TO ed_runtime;
GRANT EXECUTE ON FUNCTION app_private.context_allows_tenant_directory(uuid) TO ed_runtime;
GRANT EXECUTE ON FUNCTION app_private.context_allows_workspace(uuid, uuid) TO ed_runtime;
GRANT EXECUTE ON FUNCTION app_private.context_allows_workspace_read(uuid, uuid) TO ed_runtime;
GRANT EXECUTE ON FUNCTION app_private.context_allows_workspace_directory(uuid, uuid) TO ed_runtime;
GRANT EXECUTE ON FUNCTION app_private.context_allows_workspace_insert(uuid, uuid) TO ed_runtime;
GRANT EXECUTE ON FUNCTION app_private.context_allows_workspace_update(uuid, uuid) TO ed_runtime;
GRANT EXECUTE ON FUNCTION app_private.context_allows_subject(text) TO ed_runtime;
GRANT EXECUTE ON FUNCTION app_private.context_allows_bootstrap() TO ed_runtime;
GRANT EXECUTE ON FUNCTION app_private.context_allows_bootstrap_subject(text) TO ed_runtime;
GRANT EXECUTE ON FUNCTION app_private.context_allows_membership(uuid, text) TO ed_runtime;
GRANT EXECUTE ON FUNCTION app_private.context_allows_bootstrap_tenant(uuid, text) TO ed_runtime;
GRANT EXECUTE ON FUNCTION app_private.context_allows_tenant_user(uuid, text) TO ed_runtime;
GRANT EXECUTE ON FUNCTION app_private.context_allows_quota(uuid, text) TO ed_runtime;
GRANT EXECUTE ON FUNCTION app_private.context_allows_sprites_session(uuid, text) TO ed_runtime;

-- Give the verifier only the privileges required to check and lock live
-- membership, tenant, workspace, and session rows. The verifier's policies
-- below are its only RLS path through those tables.
GRANT USAGE ON SCHEMA app TO ed_context_verifier;
GRANT SELECT ON app.tenant_memberships, app.tenants, app.workspaces, app.agent_sessions
  TO ed_context_verifier;
GRANT UPDATE(status) ON app.tenant_memberships, app.tenants, app.workspaces, app.agent_sessions
  TO ed_context_verifier;

-- A separate non-login function owner contains the narrow SECURITY DEFINER
-- trigger functions already used by the output ledger and task activity log.
GRANT USAGE ON SCHEMA app TO ed_function_owner;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.sprites_exec_output_chunks
  TO ed_function_owner;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.sprites_exec_output_usage
  TO ed_function_owner;
GRANT INSERT ON app.agent_task_activity_events TO ed_function_owner;

-- Pin and transfer every existing SECURITY DEFINER function. No application
-- login owns a privileged trigger function after this migration.
ALTER FUNCTION app.prune_expired_sprites_exec_output_chunks(uuid, integer)
  OWNER TO ed_function_owner;
ALTER FUNCTION app.prune_expired_sprites_exec_output_chunks(uuid, integer)
  SET search_path = pg_catalog, app, pg_temp;
ALTER FUNCTION app.reserve_sprites_exec_output_bytes()
  OWNER TO ed_function_owner;
ALTER FUNCTION app.reserve_sprites_exec_output_bytes()
  SET search_path = pg_catalog, app, pg_temp;
ALTER FUNCTION app.release_sprites_exec_output_bytes()
  OWNER TO ed_function_owner;
ALTER FUNCTION app.release_sprites_exec_output_bytes()
  SET search_path = pg_catalog, app, pg_temp;
ALTER FUNCTION app.record_agent_task_activity()
  OWNER TO ed_function_owner;
ALTER FUNCTION app.record_agent_task_activity()
  SET search_path = pg_catalog, app, pg_temp;
ALTER FUNCTION app.reject_agent_task_activity_mutation()
  OWNER TO ed_function_owner;
ALTER FUNCTION app.reject_agent_task_activity_mutation()
  SET search_path = pg_catalog, app, pg_temp;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app FROM PUBLIC;

-- Verify the exact table inventory before enforcing policies. A new application
-- table must be explicitly classified in a later migration before it is usable.
DO $inventory$
DECLARE
  actual_tables text[];
  expected_tables text[] := ARRAY[
    'agent_orchestrations',
    'agent_sessions',
    'agent_task_activity_events',
    'agent_task_dependencies',
    'agent_tasks',
    'approvals',
    'audit_events',
    'caretaker_artifacts',
    'caretaker_runs',
    'knowledge_insights',
    'knowledge_snapshots',
    'model_candidate_evaluations',
    'operations',
    'project_memory_records',
    'quota_reservations',
    'schema_migrations',
    'sprites_exec_output_chunks',
    'sprites_exec_output_usage',
    'sprites_exec_processes',
    'sprites_exec_termination_outbox',
    'tenant_creation_requests',
    'tenant_memberships',
    'tenants',
    'training_datasets',
    'training_examples',
    'training_experiments',
    'user_preferences',
    'workspace_creation_requests',
    'workspace_snapshots',
    'workspaces'
  ];
  table_name text;
BEGIN
  SELECT array_agg(c.relname ORDER BY c.relname)
  INTO actual_tables
  FROM pg_class c
  INNER JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'app'
    AND c.relkind IN ('r', 'p');

  IF actual_tables IS DISTINCT FROM expected_tables THEN
    RAISE EXCEPTION 'Application table inventory changed. Expected %, found %',
      expected_tables, actual_tables;
  END IF;

  FOR table_name IN
    SELECT c.relname
    FROM pg_class c
    INNER JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'app'
      AND c.relkind IN ('r', 'p')
  LOOP
    EXECUTE format('ALTER TABLE app.%I OWNER TO ed_table_owner', table_name);
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS ed_table_owner_all ON app.%I', table_name);
    EXECUTE format(
      'CREATE POLICY ed_table_owner_all ON app.%I FOR ALL TO ed_table_owner USING (true) WITH CHECK (true)',
      table_name
    );
  END LOOP;
END;
$inventory$;

ALTER SCHEMA app OWNER TO ed_table_owner;
-- The ownership transfers are complete. Remove every temporary grant so none
-- of the restricted owner roles can create arbitrary database/schema objects.
REVOKE CREATE ON SCHEMA app FROM ed_function_owner, ed_table_owner, PUBLIC, ed_runtime;
DO $revoke_temporary_database_create$
BEGIN
  EXECUTE format(
    'REVOKE CREATE ON DATABASE %I FROM ed_table_owner, ed_context_verifier, ed_context_key_owner',
    current_database()
  );
END;
$revoke_temporary_database_create$;
GRANT USAGE ON SCHEMA app TO ed_runtime;

-- The verifier may inspect and lock only these authorization rows. It does not
-- own the tables, hold a login, or have BYPASSRLS.
CREATE POLICY ed_context_verifier_all ON app.tenant_memberships
  FOR ALL TO ed_context_verifier USING (true) WITH CHECK (true);
CREATE POLICY ed_context_verifier_all ON app.tenants
  FOR ALL TO ed_context_verifier USING (true) WITH CHECK (true);
CREATE POLICY ed_context_verifier_all ON app.workspaces
  FOR ALL TO ed_context_verifier USING (true) WITH CHECK (true);
CREATE POLICY ed_context_verifier_all ON app.agent_sessions
  FOR ALL TO ed_context_verifier USING (true) WITH CHECK (true);

-- The function owner can operate only the three trigger-maintained ledgers.
CREATE POLICY ed_function_owner_all ON app.sprites_exec_output_chunks
  FOR ALL TO ed_function_owner USING (true) WITH CHECK (true);
CREATE POLICY ed_function_owner_all ON app.sprites_exec_output_usage
  FOR ALL TO ed_function_owner USING (true) WITH CHECK (true);
CREATE POLICY ed_function_owner_all ON app.agent_task_activity_events
  FOR ALL TO ed_function_owner USING (true) WITH CHECK (true);

-- Subject, bootstrap, and tenant directory boundaries.
CREATE POLICY ed_runtime_tenant_directory_read ON app.tenants
  FOR SELECT TO ed_runtime
  USING (app_private.context_allows_tenant_directory(id));
CREATE POLICY ed_runtime_tenant_bootstrap_insert ON app.tenants
  FOR INSERT TO ed_runtime
  WITH CHECK (app_private.context_allows_bootstrap());

CREATE POLICY ed_runtime_membership_read ON app.tenant_memberships
  FOR SELECT TO ed_runtime
  USING (app_private.context_allows_membership(tenant_id, user_subject));
CREATE POLICY ed_runtime_membership_bootstrap_insert ON app.tenant_memberships
  FOR INSERT TO ed_runtime
  WITH CHECK (app_private.context_allows_bootstrap_subject(user_subject));

CREATE POLICY ed_runtime_tenant_creation_requests ON app.tenant_creation_requests
  FOR ALL TO ed_runtime
  USING (app_private.context_allows_bootstrap_subject(user_subject))
  WITH CHECK (app_private.context_allows_bootstrap_subject(user_subject));

CREATE POLICY ed_runtime_workspace_creation_requests ON app.workspace_creation_requests
  FOR ALL TO ed_runtime
  USING (app_private.context_allows_tenant_user(tenant_id, user_subject))
  WITH CHECK (app_private.context_allows_tenant_user(tenant_id, user_subject));

CREATE POLICY ed_runtime_user_preferences ON app.user_preferences
  FOR ALL TO ed_runtime
  USING (app_private.context_allows_subject(user_subject))
  WITH CHECK (app_private.context_allows_subject(user_subject));

CREATE POLICY ed_runtime_quota_reservations ON app.quota_reservations
  FOR ALL TO ed_runtime
  USING (app_private.context_allows_quota(tenant_id, user_subject))
  WITH CHECK (app_private.context_allows_quota(tenant_id, user_subject));

-- Workspace-scoped application data. A tenant context with no workspace claim
-- is intentionally used only for tenant-level directory/list operations.
DO $workspace_policies$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'agent_orchestrations',
    'agent_task_dependencies',
    'agent_tasks',
    'approvals',
    'caretaker_artifacts',
    'caretaker_runs',
    'knowledge_insights',
    'knowledge_snapshots',
    'model_candidate_evaluations',
    'operations',
    'project_memory_records',
    'training_datasets',
    'training_examples',
    'training_experiments',
    'workspace_snapshots'
  ]
  LOOP
    EXECUTE format(
      'CREATE POLICY ed_runtime_workspace_read ON app.%I FOR SELECT TO ed_runtime USING (app_private.context_allows_workspace_read(tenant_id, workspace_id))',
      table_name
    );
    EXECUTE format(
      'CREATE POLICY ed_runtime_workspace_insert ON app.%I FOR INSERT TO ed_runtime WITH CHECK (app_private.context_allows_workspace(tenant_id, workspace_id))',
      table_name
    );
    EXECUTE format(
      'CREATE POLICY ed_runtime_workspace_update ON app.%I FOR UPDATE TO ed_runtime USING (app_private.context_allows_workspace(tenant_id, workspace_id)) WITH CHECK (app_private.context_allows_workspace(tenant_id, workspace_id))',
      table_name
    );
    EXECUTE format(
      'CREATE POLICY ed_runtime_workspace_delete ON app.%I FOR DELETE TO ed_runtime USING (app_private.context_allows_workspace(tenant_id, workspace_id))',
      table_name
    );
  END LOOP;
END;
$workspace_policies$;

CREATE POLICY ed_runtime_workspaces_directory_read ON app.workspaces
  FOR SELECT TO ed_runtime
  USING (app_private.context_allows_workspace_directory(tenant_id, id));
CREATE POLICY ed_runtime_workspaces_insert ON app.workspaces
  FOR INSERT TO ed_runtime
  WITH CHECK (app_private.context_allows_workspace_insert(tenant_id, id));
CREATE POLICY ed_runtime_workspaces_update ON app.workspaces
  FOR UPDATE TO ed_runtime
  USING (app_private.context_allows_workspace_read(tenant_id, id))
  WITH CHECK (app_private.context_allows_workspace_update(tenant_id, id));

CREATE POLICY ed_runtime_agent_sessions_read ON app.agent_sessions
  FOR SELECT TO ed_runtime
  USING (
    app_private.context_allows_workspace_read(tenant_id, workspace_id)
    AND app_private.context_allows_subject(created_by_subject)
  );
CREATE POLICY ed_runtime_agent_sessions_insert ON app.agent_sessions
  FOR INSERT TO ed_runtime
  WITH CHECK (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(created_by_subject)
  );
CREATE POLICY ed_runtime_agent_sessions_update ON app.agent_sessions
  FOR UPDATE TO ed_runtime
  USING (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(created_by_subject)
  )
  WITH CHECK (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(created_by_subject)
  );
CREATE POLICY ed_runtime_agent_sessions_delete ON app.agent_sessions
  FOR DELETE TO ed_runtime
  USING (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(created_by_subject)
  );

CREATE POLICY ed_runtime_audit_events_read ON app.audit_events
  FOR SELECT TO ed_runtime
  USING (app_private.context_allows_workspace_read(tenant_id, workspace_id));
CREATE POLICY ed_runtime_audit_events_insert ON app.audit_events
  FOR INSERT TO ed_runtime
  WITH CHECK (
    app_private.context_allows_workspace_directory(tenant_id, workspace_id)
    OR app_private.context_allows_bootstrap_tenant(tenant_id, actor_subject)
  );

CREATE POLICY ed_runtime_task_activity_read ON app.agent_task_activity_events
  FOR SELECT TO ed_runtime
  USING (app_private.context_allows_workspace_read(tenant_id, workspace_id));

-- Sprites process data is scoped to the authenticated owner's registered Eve
-- session. Cross-tenant reconciliation uses a separate outbox-only DB login.
CREATE POLICY ed_runtime_sprites_processes ON app.sprites_exec_processes
  FOR ALL TO ed_runtime
  USING (app_private.context_allows_sprites_session(tenant_id, eve_session_id))
  WITH CHECK (app_private.context_allows_sprites_session(tenant_id, eve_session_id));
CREATE POLICY ed_runtime_sprites_output_chunks ON app.sprites_exec_output_chunks
  FOR ALL TO ed_runtime
  USING (app_private.context_allows_sprites_session(tenant_id, eve_session_id))
  WITH CHECK (app_private.context_allows_sprites_session(tenant_id, eve_session_id));
CREATE POLICY ed_runtime_sprites_termination_outbox ON app.sprites_exec_termination_outbox
  FOR ALL TO ed_runtime
  USING (app_private.context_allows_sprites_session(tenant_id, eve_session_id))
  WITH CHECK (app_private.context_allows_sprites_session(tenant_id, eve_session_id));
CREATE POLICY ed_runtime_sprites_output_usage_read ON app.sprites_exec_output_usage
  FOR SELECT TO ed_runtime
  USING (app_private.context_allows_tenant(tenant_id));

-- Cross-tenant termination processing uses a separate login and can touch
-- only this durable outbox. It has no signed-context key or owner-role access.
CREATE POLICY ed_worker_termination_outbox ON app.sprites_exec_termination_outbox
  FOR ALL TO ed_worker_runtime USING (true) WITH CHECK (true);

-- The runtime group receives ordinary DML only where the application requires
-- it. RLS remains the tenant/workspace boundary; column grants narrow lock-only
-- updates on authorization/session rows.
REVOKE ALL ON ALL TABLES IN SCHEMA app FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA app TO ed_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA app TO ed_runtime;
GRANT USAGE ON SCHEMA app TO ed_worker_runtime;
GRANT SELECT, UPDATE ON app.sprites_exec_termination_outbox TO ed_worker_runtime;

REVOKE ALL ON app.schema_migrations FROM ed_runtime;
REVOKE UPDATE, DELETE ON app.tenants, app.tenant_memberships FROM ed_runtime;
REVOKE UPDATE, DELETE ON app.audit_events FROM ed_runtime;
REVOKE INSERT, UPDATE, DELETE ON app.agent_task_activity_events FROM ed_runtime;
REVOKE INSERT, UPDATE, DELETE ON app.sprites_exec_output_usage FROM ed_runtime;
REVOKE UPDATE, DELETE ON app.sprites_exec_output_chunks FROM ed_runtime;
REVOKE DELETE ON app.agent_sessions, app.workspaces, app.workspace_snapshots,
  app.sprites_exec_processes, app.sprites_exec_termination_outbox FROM ed_runtime;

REVOKE UPDATE ON app.agent_sessions FROM ed_runtime;
GRANT UPDATE(status) ON app.agent_sessions TO ed_runtime;
REVOKE UPDATE ON app.tenant_creation_requests FROM ed_runtime;
GRANT UPDATE(tenant_id, status) ON app.tenant_creation_requests TO ed_runtime;
REVOKE UPDATE ON app.workspace_creation_requests FROM ed_runtime;
GRANT UPDATE(workspace_id, status) ON app.workspace_creation_requests TO ed_runtime;

-- The migration ledger is owner/migrator-only. The application runtime has no
-- direct visibility into migration metadata or the signing key material.
REVOKE ALL ON app.schema_migrations FROM ed_runtime;
REVOKE ALL ON app_keys.context_signing_keys FROM PUBLIC, ed_runtime;
REVOKE ALL ON SCHEMA app_keys FROM PUBLIC, ed_runtime;
REVOKE CREATE ON SCHEMA app FROM PUBLIC, ed_runtime;
REVOKE CREATE ON SCHEMA app_private FROM PUBLIC, ed_runtime;

-- Transfer existing SECURITY DEFINER ownership and pinning are asserted here.
DO $assert_boundary$
DECLARE
  table_count integer;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('ed_runtime', 'ed_table_owner', 'ed_context_verifier', 'ed_context_key_owner', 'ed_function_owner', 'ed_worker_runtime')
      AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolcanlogin)
  ) THEN
    RAISE EXCEPTION 'A database privilege group has login, administrative, or RLS-bypass capability';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('ed_runtime_login', 'ed_worker_login')
      AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR NOT rolcanlogin)
  ) THEN
    RAISE EXCEPTION 'A runtime login has administrative or RLS-bypass capability, or cannot log in';
  END IF;

  IF (
    SELECT pg_get_userbyid(nspowner)
    FROM pg_namespace
    WHERE nspname = 'app'
  ) IS DISTINCT FROM 'ed_table_owner'
     OR (
       SELECT pg_get_userbyid(nspowner)
       FROM pg_namespace
       WHERE nspname = 'app_private'
     ) IS DISTINCT FROM 'ed_context_verifier'
     OR (
       SELECT pg_get_userbyid(nspowner)
       FROM pg_namespace
       WHERE nspname = 'app_keys'
     ) IS DISTINCT FROM 'ed_context_key_owner' THEN
    RAISE EXCEPTION 'Application/private/key schema ownership is incorrect';
  END IF;

  IF NOT pg_has_role('ed_runtime_login', 'ed_runtime', 'MEMBER')
     OR NOT pg_has_role('ed_worker_login', 'ed_worker_runtime', 'MEMBER') THEN
    RAISE EXCEPTION 'Runtime login role membership is incomplete';
  END IF;

  IF has_database_privilege('ed_table_owner', current_database(), 'CREATE')
     OR has_database_privilege('ed_context_verifier', current_database(), 'CREATE')
     OR has_database_privilege('ed_context_key_owner', current_database(), 'CREATE')
     OR has_database_privilege('ed_function_owner', current_database(), 'CREATE')
     OR has_database_privilege('ed_runtime', current_database(), 'CREATE')
     OR has_database_privilege('ed_runtime_login', current_database(), 'CREATE')
     OR has_database_privilege('ed_worker_runtime', current_database(), 'CREATE')
     OR has_database_privilege('ed_worker_login', current_database(), 'CREATE') THEN
    RAISE EXCEPTION 'A restricted owner or runtime role retained database CREATE';
  END IF;

  IF has_schema_privilege('ed_function_owner', 'app', 'CREATE') THEN
    RAISE EXCEPTION 'The SECURITY DEFINER function owner retained app schema CREATE';
  END IF;

  IF pg_has_role('ed_runtime_login', 'ed_worker_runtime', 'MEMBER')
     OR pg_has_role('ed_worker_login', 'ed_runtime', 'MEMBER')
     OR pg_has_role('ed_runtime_login', 'ed_table_owner', 'MEMBER')
     OR pg_has_role('ed_runtime_login', 'ed_context_verifier', 'MEMBER')
     OR pg_has_role('ed_runtime_login', 'ed_context_key_owner', 'MEMBER')
     OR pg_has_role('ed_runtime_login', 'ed_function_owner', 'MEMBER')
     OR pg_has_role('ed_worker_login', 'ed_table_owner', 'MEMBER')
     OR pg_has_role('ed_worker_login', 'ed_context_verifier', 'MEMBER')
     OR pg_has_role('ed_worker_login', 'ed_context_key_owner', 'MEMBER')
     OR pg_has_role('ed_worker_login', 'ed_function_owner', 'MEMBER') THEN
    RAISE EXCEPTION 'A runtime login can assume a worker or owner role';
  END IF;

  IF has_table_privilege('ed_worker_login', 'app.sprites_exec_termination_outbox', 'SELECT') IS NOT TRUE
     OR has_table_privilege('ed_worker_login', 'app.sprites_exec_termination_outbox', 'UPDATE') IS NOT TRUE
     OR has_table_privilege('ed_worker_login', 'app.sprites_exec_termination_outbox', 'INSERT')
     OR has_table_privilege('ed_worker_login', 'app.sprites_exec_termination_outbox', 'DELETE')
     OR has_table_privilege('ed_worker_login', 'app.sprites_exec_processes', 'SELECT')
     OR has_table_privilege('ed_worker_login', 'app.workspaces', 'SELECT')
     OR has_table_privilege('ed_worker_login', 'app_keys.context_signing_keys', 'SELECT') THEN
    RAISE EXCEPTION 'Termination worker privileges exceed the outbox boundary';
  END IF;

  IF pg_has_role('ed_runtime', 'ed_table_owner', 'MEMBER')
     OR pg_has_role('ed_runtime', 'ed_context_verifier', 'MEMBER')
     OR pg_has_role('ed_runtime', 'ed_context_key_owner', 'MEMBER')
     OR pg_has_role('ed_runtime', 'ed_function_owner', 'MEMBER')
     OR pg_has_role('ed_context_verifier', 'ed_table_owner', 'MEMBER')
     OR pg_has_role('ed_context_verifier', 'ed_context_key_owner', 'MEMBER')
     OR pg_has_role('ed_function_owner', 'ed_table_owner', 'MEMBER')
     OR pg_has_role('ed_function_owner', 'ed_context_verifier', 'MEMBER') THEN
    RAISE EXCEPTION 'Runtime, verifier, or function roles can assume an owner role';
  END IF;

  IF has_schema_privilege('ed_worker_runtime', 'app', 'CREATE')
     OR has_schema_privilege('ed_worker_runtime', 'app_private', 'USAGE')
     OR has_schema_privilege('ed_worker_runtime', 'app_keys', 'USAGE')
     OR has_table_privilege('ed_worker_runtime', 'app.sprites_exec_processes', 'SELECT')
     OR has_table_privilege('ed_worker_runtime', 'app.workspaces', 'SELECT')
     OR has_table_privilege('ed_worker_runtime', 'app_keys.context_signing_keys', 'SELECT') THEN
    RAISE EXCEPTION 'Termination worker can access objects outside the outbox boundary';
  END IF;

  IF has_schema_privilege('ed_runtime', 'app', 'CREATE')
     OR has_schema_privilege('ed_runtime', 'app_private', 'CREATE')
     OR has_schema_privilege('ed_runtime', 'app_keys', 'USAGE')
     OR has_table_privilege('ed_runtime', 'app_keys.context_signing_keys', 'SELECT')
     OR has_table_privilege('ed_runtime', 'app_keys.context_signing_keys', 'INSERT')
     OR has_table_privilege('ed_runtime', 'app_keys.context_signing_keys', 'UPDATE')
     OR has_table_privilege('ed_runtime', 'app_keys.context_signing_keys', 'DELETE')
     OR has_table_privilege('ed_runtime', 'app.schema_migrations', 'SELECT') THEN
    RAISE EXCEPTION 'Runtime can create protected objects, read signing keys, or read migration metadata';
  END IF;

  IF NOT has_table_privilege('ed_context_verifier', 'app_keys.context_signing_keys', 'SELECT')
     OR has_table_privilege('ed_context_verifier', 'app_keys.context_signing_keys', 'INSERT')
     OR has_table_privilege('ed_context_verifier', 'app_keys.context_signing_keys', 'UPDATE')
     OR has_table_privilege('ed_context_verifier', 'app_keys.context_signing_keys', 'DELETE') THEN
    RAISE EXCEPTION 'Verifier key access is not read-only';
  END IF;

  SELECT count(*) INTO table_count
  FROM pg_class c
  INNER JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'app'
    AND c.relkind IN ('r', 'p')
    AND c.relrowsecurity
    AND c.relforcerowsecurity
    AND pg_get_userbyid(c.relowner) = 'ed_table_owner';

  IF table_count <> 30 THEN
    RAISE EXCEPTION 'Expected 30 forced-RLS application tables owned by ed_table_owner, found %', table_count;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    INNER JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'app'
      AND p.prosecdef
      AND (
        pg_get_userbyid(p.proowner) <> 'ed_function_owner'
        OR NOT (p.proconfig @> ARRAY['search_path=pg_catalog, app, pg_temp'])
      )
  ) THEN
    RAISE EXCEPTION 'An application SECURITY DEFINER function has unsafe ownership or search_path';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    INNER JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'app_private'
      AND p.prosecdef
      AND (
        pg_get_userbyid(p.proowner) <> 'ed_context_verifier'
        OR NOT (p.proconfig @> ARRAY['search_path=pg_catalog, app_private, pg_temp'])
      )
  ) THEN
    RAISE EXCEPTION 'A context SECURITY DEFINER function has unsafe ownership or search_path';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_proc p
    INNER JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'app_private'
      AND p.proname = 'verified_context'
      AND p.prosecdef
      AND pg_get_userbyid(p.proowner) = 'ed_context_verifier'
      AND p.proconfig @> ARRAY['search_path=pg_catalog, app_private, pg_temp']
  ) THEN
    RAISE EXCEPTION 'Signed context verifier ownership or pinned search_path is incorrect';
  END IF;
END;
$assert_boundary$;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0014_signed_tenant_rls_boundary')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
