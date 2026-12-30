-- Prove Axiom storage is isolated from human, worker and application roles.
-- Run after migration 0032 against disposable PostgreSQL.
BEGIN;

DO $assert_axiom_roles$
DECLARE login_oid oid;
DECLARE runtime_oid oid;
DECLARE owner_oid oid;
BEGIN
  SELECT oid INTO login_oid FROM pg_roles WHERE rolname = 'ed_axiom_login';
  SELECT oid INTO runtime_oid FROM pg_roles WHERE rolname = 'ed_axiom_runtime';
  SELECT oid INTO owner_oid FROM pg_roles WHERE rolname = 'ed_axiom_mailbox_owner';

  IF login_oid IS NULL OR runtime_oid IS NULL OR owner_oid IS NULL THEN
    RAISE EXCEPTION 'Axiom roles were not created';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('ed_axiom_login', 'ed_axiom_runtime', 'ed_axiom_mailbox_owner')
      AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication)
  ) THEN
    RAISE EXCEPTION 'Axiom roles have elevated PostgreSQL attributes';
  END IF;

  IF (SELECT rolcanlogin FROM pg_roles WHERE oid = owner_oid)
     OR (SELECT rolcanlogin FROM pg_roles WHERE oid = runtime_oid)
     OR NOT (SELECT rolcanlogin FROM pg_roles WHERE oid = login_oid) THEN
    RAISE EXCEPTION 'Axiom login/NOLOGIN role boundary is invalid';
  END IF;

  IF NOT pg_has_role('ed_axiom_login', 'ed_axiom_runtime', 'MEMBER')
     OR EXISTS (
       SELECT 1
       FROM pg_auth_members m
       JOIN pg_roles granted_role ON granted_role.oid = m.roleid
       WHERE m.member = login_oid
         AND granted_role.rolname <> 'ed_axiom_runtime'
     ) THEN
    RAISE EXCEPTION 'Axiom login must inherit only the Axiom runtime role';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_auth_members
    WHERE member = runtime_oid
  ) OR EXISTS (
    SELECT 1 FROM pg_auth_members
    WHERE member = owner_oid
  ) THEN
    RAISE EXCEPTION 'Axiom runtime/owner roles must not inherit other roles';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_auth_members m
    JOIN pg_roles granted ON granted.oid = m.roleid
    WHERE m.member = owner_oid
      AND granted.rolname IN (
        'ed_runtime', 'ed_worker_runtime', 'ed_table_owner',
        'ed_function_owner', 'ed_context_verifier', 'ed_context_key_owner'
      )
  ) THEN
    RAISE EXCEPTION 'Axiom mailbox owner inherited a privileged application role';
  END IF;
END;
$assert_axiom_roles$;

DO $assert_axiom_schema$
DECLARE table_name text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_namespace
    WHERE nspname = 'axiom_private'
      AND nspowner = 'ed_axiom_mailbox_owner'::regrole
  ) THEN
    RAISE EXCEPTION 'Axiom schema is not owned by the dedicated NOLOGIN owner';
  END IF;

  IF NOT has_schema_privilege('ed_axiom_login', 'axiom_private', 'USAGE')
     OR has_schema_privilege('ed_axiom_login', 'axiom_private', 'CREATE')
     OR has_database_privilege('ed_axiom_login', current_database(), 'CREATE')
     OR has_schema_privilege('ed_axiom_login', 'app', 'USAGE') THEN
    RAISE EXCEPTION 'Axiom login schema/database privileges exceed the mailbox boundary';
  END IF;

  FOREACH table_name IN ARRAY ARRAY[
    'runtime_registry', 'pairing_challenges', 'runtime_keys', 'workspace_grants',
    'messages', 'deliveries', 'request_nonces'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'axiom_private'
        AND c.relname = table_name
        AND c.relrowsecurity
        AND c.relforcerowsecurity
        AND c.relowner = 'ed_axiom_mailbox_owner'::regrole
    ) THEN
      RAISE EXCEPTION 'Axiom table % is missing, incorrectly owned, or lacks FORCE RLS', table_name;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'axiom_private'
        AND c.relname = table_name
        AND (
          has_table_privilege('ed_axiom_login', c.oid, 'SELECT')
          OR has_table_privilege('ed_axiom_login', c.oid, 'INSERT')
          OR has_table_privilege('ed_axiom_login', c.oid, 'UPDATE')
          OR has_table_privilege('ed_axiom_login', c.oid, 'DELETE')
          OR has_table_privilege('ed_axiom_runtime', c.oid, 'SELECT')
        )
    ) THEN
      RAISE EXCEPTION 'Axiom runtime has direct table access to %', table_name;
    END IF;
  END LOOP;

  IF has_table_privilege('ed_axiom_login', 'app.workspaces', 'SELECT')
     OR has_table_privilege('ed_axiom_login', 'app.tenant_memberships', 'SELECT')
     OR has_table_privilege('ed_axiom_login', 'app.agent_tasks', 'SELECT')
     OR has_table_privilege('ed_axiom_login', 'app.local_workers', 'SELECT')
     OR has_table_privilege('ed_axiom_login', 'app.external_agent_grants', 'SELECT') THEN
    RAISE EXCEPTION 'Axiom login can read ordinary application or worker tables';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM app.schema_migrations
    WHERE migration_id = '0032_axiom_runtime_mailbox_storage'
  ) THEN
    RAISE EXCEPTION 'Axiom storage migration did not record itself';
  END IF;
END;
$assert_axiom_schema$;

ROLLBACK;
