-- Prove Axiom storage is isolated from human, worker and application roles.
-- Run after migration 0032 against disposable PostgreSQL.
BEGIN;

DO $assert_axiom_roles$
DECLARE login_oid oid;
DECLARE runtime_oid oid;
DECLARE owner_oid oid;
DECLARE owner_member_count integer;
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

  IF (SELECT rolinherit FROM pg_roles WHERE oid = owner_oid)
     OR (SELECT rolinherit FROM pg_roles WHERE oid = runtime_oid)
     OR NOT (SELECT rolinherit FROM pg_roles WHERE oid = login_oid) THEN
    RAISE EXCEPTION 'Axiom owner/runtime must be NOINHERIT and login must be INHERIT';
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

  SELECT count(*) INTO owner_member_count
  FROM pg_auth_members
  WHERE roleid = owner_oid;
  IF owner_member_count <> 1 THEN
    RAISE EXCEPTION 'Axiom owner role must have exactly one explicit migration membership';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_auth_members m
    JOIN pg_roles member_role ON member_role.oid = m.member
    JOIN pg_roles granted_role ON granted_role.oid = m.roleid
    WHERE member_role.rolname IN ('ed_migration_ci', 'postgres')
      AND granted_role.rolname = 'ed_axiom_mailbox_owner'
      AND NOT m.admin_option
      AND NOT m.inherit_option
      AND m.set_option
  ) THEN
    RAISE EXCEPTION 'Axiom owner must have exactly the explicit SET-only migration membership';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_auth_members m
    JOIN pg_roles member_role ON member_role.oid = m.member
    JOIN pg_roles granted_role ON granted_role.oid = m.roleid
    WHERE member_role.rolname = 'ed_axiom_login'
      AND granted_role.rolname = 'ed_axiom_runtime'
      AND NOT m.admin_option
      AND m.inherit_option
      AND m.set_option
  ) THEN
    RAISE EXCEPTION 'Axiom login must inherit its runtime role without ADMIN OPTION';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_auth_members m
    JOIN pg_roles member_role ON member_role.oid = m.member
    JOIN pg_roles granted_role ON granted_role.oid = m.roleid
    WHERE member_role.rolname IN ('ed_axiom_mailbox_owner', 'ed_axiom_runtime')
       OR (granted_role.rolname = 'ed_axiom_mailbox_owner'
           AND member_role.rolname NOT IN ('ed_migration_ci', 'postgres'))
       OR granted_role.rolname = 'ed_axiom_login'
       OR (granted_role.rolname = 'ed_axiom_runtime' AND member_role.rolname <> 'ed_axiom_login')
       OR (member_role.rolname = 'ed_axiom_login' AND granted_role.rolname <> 'ed_axiom_runtime')
  ) THEN
    RAISE EXCEPTION 'Axiom roles have unexpected direct or transitive memberships';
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
     OR has_database_privilege('ed_axiom_mailbox_owner', current_database(), 'CREATE')
     OR has_schema_privilege('ed_axiom_login', 'app', 'USAGE') THEN
    RAISE EXCEPTION 'Axiom runtime or mailbox owner schema/database privileges exceed the mailbox boundary';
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


-- Prove the delivery model can represent both Nova-service and Axiom-runtime
-- recipients while rejecting a delivery whose target disagrees with its message.
SET ROLE ed_axiom_mailbox_owner;
DO $assert_delivery_directions$
DECLARE
  sender_runtime uuid := '33000000-0000-4000-8000-000000000031';
  receiver_runtime uuid := '33000000-0000-4000-8000-000000000032';
  sender_grant uuid := '44000000-0000-4000-8000-000000000031';
  receiver_grant uuid := '44000000-0000-4000-8000-000000000032';
  nova_message uuid := '55000000-0000-4000-8000-000000000031';
  axiom_message uuid := '55000000-0000-4000-8000-000000000032';
  rejected boolean := false;
BEGIN
  INSERT INTO axiom_private.runtime_registry(runtime_id, display_label)
  VALUES (sender_runtime, 'sender-test'), (receiver_runtime, 'receiver-test');

  INSERT INTO axiom_private.workspace_grants(
    grant_id, runtime_id, tenant_id, workspace_id, capabilities,
    approved_by_subject, expires_at
  ) VALUES
    (sender_grant, sender_runtime,
     '11000000-0000-4000-8000-000000000031',
     '22000000-0000-4000-8000-000000000031',
     ARRAY['message.send'], 'migration-test', clock_timestamp() + interval '1 day'),
    (receiver_grant, receiver_runtime,
     '11000000-0000-4000-8000-000000000031',
     '22000000-0000-4000-8000-000000000031',
     ARRAY['message.receive'], 'migration-test', clock_timestamp() + interval '1 day');

  INSERT INTO axiom_private.messages(
    message_id, grant_id, tenant_id, workspace_id, direction,
    sender_runtime_id, recipient_runtime_id, correlation_id, idempotency_key,
    schema_version, payload_bytes, payload, payload_sha256, expires_at
  ) VALUES
    (nova_message, sender_grant,
     '11000000-0000-4000-8000-000000000031',
     '22000000-0000-4000-8000-000000000031', 'to_nova',
     sender_runtime, NULL,
     '66000000-0000-4000-8000-000000000031',
     '77000000-0000-4000-8000-000000000031',
     1, convert_to('{}', 'UTF8'), '{}'::jsonb, repeat('0', 64),
     clock_timestamp() + interval '1 hour'),
    (axiom_message, receiver_grant,
     '11000000-0000-4000-8000-000000000031',
     '22000000-0000-4000-8000-000000000031', 'to_axiom',
     NULL, receiver_runtime,
     '66000000-0000-4000-8000-000000000032',
     '77000000-0000-4000-8000-000000000032',
     1, convert_to('{}', 'UTF8'), '{}'::jsonb, repeat('0', 64),
     clock_timestamp() + interval '1 hour');

  INSERT INTO axiom_private.deliveries(
    delivery_id, message_id, recipient_kind, recipient_runtime_id, grant_id
  ) VALUES
    ('88000000-0000-4000-8000-000000000031', nova_message, 'nova_service', NULL, sender_grant),
    ('88000000-0000-4000-8000-000000000032', axiom_message, 'axiom_runtime', receiver_runtime, receiver_grant);

  BEGIN
    INSERT INTO axiom_private.deliveries(
      delivery_id, message_id, recipient_kind, recipient_runtime_id, grant_id
    ) VALUES (
      '88000000-0000-4000-8000-000000000033',
      nova_message, 'axiom_runtime', sender_runtime, sender_grant
    );
  EXCEPTION WHEN OTHERS THEN
    rejected := true;
  END;

  IF NOT rejected THEN
    RAISE EXCEPTION 'delivery trigger accepted an Axiom recipient for a Nova-directed message';
  END IF;

  IF (SELECT count(*) FROM axiom_private.deliveries
      WHERE message_id IN (nova_message, axiom_message)) <> 2 THEN
    RAISE EXCEPTION 'both valid delivery directions were not persisted';
  END IF;
END;
$assert_delivery_directions$;
RESET ROLE;

ROLLBACK;
