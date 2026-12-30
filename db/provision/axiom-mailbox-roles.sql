\if :{?migration_role}
\else
  \echo 'migration_role psql variable is required'
  \quit 2
\endif

-- Run only as a privileged PostgreSQL role provisioner, before migrations
-- 0032/0035. The schema migration login receives SET-only ownership authority,
-- never membership in either machine runtime role.
SELECT set_config('axiom.provision_migration_role', :'migration_role', false);

DO $provision_axiom_mailbox_roles$
DECLARE
  migration_role_name text := current_setting('axiom.provision_migration_role');
  membership_edge record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = migration_role_name) THEN
    RAISE EXCEPTION 'Axiom migration role % does not exist', migration_role_name;
  END IF;
  IF migration_role_name IN (
    'ed_axiom_mailbox_owner', 'ed_axiom_runtime', 'ed_axiom_login',
    'ed_nova_mailbox_runtime', 'ed_nova_mailbox_login'
  ) THEN
    RAISE EXCEPTION 'Axiom migration role cannot be a mailbox machine role';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ed_axiom_mailbox_owner') THEN
    CREATE ROLE ed_axiom_mailbox_owner NOLOGIN NOINHERIT
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ed_axiom_runtime') THEN
    CREATE ROLE ed_axiom_runtime NOLOGIN NOINHERIT
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ed_axiom_login') THEN
    CREATE ROLE ed_axiom_login LOGIN INHERIT
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ed_nova_mailbox_runtime') THEN
    CREATE ROLE ed_nova_mailbox_runtime NOLOGIN NOINHERIT
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ed_nova_mailbox_login') THEN
    CREATE ROLE ed_nova_mailbox_login LOGIN INHERIT
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;

  ALTER ROLE ed_axiom_mailbox_owner NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  ALTER ROLE ed_axiom_runtime NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  ALTER ROLE ed_axiom_login LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  ALTER ROLE ed_nova_mailbox_runtime NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  ALTER ROLE ed_nova_mailbox_login LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

  -- Remove every pre-existing edge touching a machine role. As the privileged
  -- provisioner, this can clean edges originally granted by any role.
  FOR membership_edge IN
    SELECT DISTINCT
      member_role.rolname AS member_name,
      granted_role.rolname AS granted_name,
      grantor_role.rolname AS grantor_name
    FROM pg_auth_members AS membership
    JOIN pg_roles AS member_role ON member_role.oid = membership.member
    JOIN pg_roles AS granted_role ON granted_role.oid = membership.roleid
    JOIN pg_roles AS grantor_role ON grantor_role.oid = membership.grantor
    WHERE member_role.rolname IN (
      'ed_axiom_mailbox_owner', 'ed_axiom_runtime', 'ed_axiom_login',
      'ed_nova_mailbox_runtime', 'ed_nova_mailbox_login'
    )
       OR granted_role.rolname IN (
      'ed_axiom_mailbox_owner', 'ed_axiom_runtime', 'ed_axiom_login',
      'ed_nova_mailbox_runtime', 'ed_nova_mailbox_login'
    )
    ORDER BY member_name, granted_name, grantor_name
  LOOP
    EXECUTE format(
      'REVOKE %I FROM %I GRANTED BY %I',
      membership_edge.granted_name,
      membership_edge.member_name,
      membership_edge.grantor_name
    );
  END LOOP;

  EXECUTE format(
    'GRANT ed_axiom_mailbox_owner TO %I WITH INHERIT FALSE, SET TRUE',
    migration_role_name
  );
  EXECUTE 'GRANT ed_axiom_runtime TO ed_axiom_login WITH INHERIT TRUE, SET TRUE';
  EXECUTE 'GRANT ed_nova_mailbox_runtime TO ed_nova_mailbox_login WITH INHERIT TRUE, SET TRUE';

  IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'axiom_private') THEN
    EXECUTE 'CREATE SCHEMA axiom_private AUTHORIZATION ed_axiom_mailbox_owner';
  ELSIF (
    SELECT nspowner <> (SELECT oid FROM pg_roles WHERE rolname = 'ed_axiom_mailbox_owner')
    FROM pg_namespace WHERE nspname = 'axiom_private'
  ) THEN
    RAISE EXCEPTION 'Existing axiom_private schema is not owned by ed_axiom_mailbox_owner';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_auth_members AS membership
    JOIN pg_roles AS member_role ON member_role.oid = membership.member
    JOIN pg_roles AS granted_role ON granted_role.oid = membership.roleid
    WHERE member_role.rolname = migration_role_name
      AND granted_role.rolname = 'ed_axiom_mailbox_owner'
      AND NOT membership.admin_option
      AND NOT membership.inherit_option
      AND membership.set_option
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_auth_members AS membership
    JOIN pg_roles AS member_role ON member_role.oid = membership.member
    JOIN pg_roles AS granted_role ON granted_role.oid = membership.roleid
    WHERE member_role.rolname = 'ed_axiom_login'
      AND granted_role.rolname = 'ed_axiom_runtime'
      AND NOT membership.admin_option
      AND membership.inherit_option
      AND membership.set_option
  ) OR NOT EXISTS (
    SELECT 1
    FROM pg_auth_members AS membership
    JOIN pg_roles AS member_role ON member_role.oid = membership.member
    JOIN pg_roles AS granted_role ON granted_role.oid = membership.roleid
    WHERE member_role.rolname = 'ed_nova_mailbox_login'
      AND granted_role.rolname = 'ed_nova_mailbox_runtime'
      AND NOT membership.admin_option
      AND membership.inherit_option
      AND membership.set_option
  ) THEN
    RAISE EXCEPTION 'Axiom/Nova PostgreSQL role provisioning did not produce the exact intended membership graph';
  END IF;
END;
$provision_axiom_mailbox_roles$;
