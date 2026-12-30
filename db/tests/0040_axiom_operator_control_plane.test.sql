-- Verify the complete Axiom operator function surface and its privilege boundary.
BEGIN;

DO $assert_operator_function_contract$
DECLARE
  function_name text;
  function_signature text;
BEGIN
  FOREACH function_name IN ARRAY ARRAY[
    'operator_create_pairing_challenge_idempotent',
    'operator_get_pairing_challenge',
    'operator_complete_pairing_challenge',
    'operator_create_workspace_grant',
    'operator_revoke_workspace_grant',
    'operator_list_workspace_runtimes',
    'operator_list_workspace_runtime_status'
  ] LOOP
    SELECT format('%I.%I', namespace.nspname, procedure.proname)
    INTO function_signature
    FROM pg_proc AS procedure
    JOIN pg_namespace AS namespace ON namespace.oid = procedure.pronamespace
    JOIN pg_roles AS owner_role ON owner_role.oid = procedure.proowner
    WHERE namespace.nspname = 'axiom_private'
      AND procedure.proname = function_name
      AND procedure.prosecdef
      AND owner_role.rolname = 'ed_axiom_mailbox_owner'
      AND (
        (function_name = 'operator_create_pairing_challenge_idempotent'
          AND procedure.proconfig @> ARRAY['search_path=pg_catalog, axiom_private, app_private, pg_temp'])
        OR
        (function_name <> 'operator_create_pairing_challenge_idempotent'
          AND procedure.proconfig @> ARRAY['search_path=pg_catalog, axiom_private, pg_temp'])
      )
    LIMIT 1;
    IF function_signature IS NULL THEN
      RAISE EXCEPTION 'Axiom operator function % is missing, not SECURITY DEFINER, or has an unsafe owner/search_path', function_name;
    END IF;
    function_signature := NULL;
  END LOOP;

  IF has_function_privilege('ed_axiom_login',
       'axiom_private.operator_create_pairing_challenge_idempotent(uuid,uuid,uuid,text,text,text,text,bytea,text,text,text)', 'EXECUTE')
     OR has_function_privilege('ed_nova_mailbox_login',
       'axiom_private.operator_create_pairing_challenge_idempotent(uuid,uuid,uuid,text,text,text,text,bytea,text,text,text)', 'EXECUTE')
     OR has_function_privilege('ed_axiom_login',
       'axiom_private.operator_create_workspace_grant(uuid,uuid,uuid,text[],timestamptz)', 'EXECUTE')
     OR has_function_privilege('ed_nova_mailbox_login',
       'axiom_private.operator_revoke_workspace_grant(uuid,uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('ed_runtime',
       'axiom_private.operator_create_pairing_challenge(uuid,uuid,uuid,uuid,text,text,text,text,bytea,text,text,text)', 'EXECUTE')
     OR NOT has_function_privilege('ed_runtime',
       'axiom_private.operator_create_pairing_challenge_idempotent(uuid,uuid,uuid,text,text,text,text,bytea,text,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Axiom operator function grants do not match the least-privilege contract';
  END IF;

  IF has_table_privilege('ed_runtime', 'axiom_private.runtime_registry', 'SELECT')
     OR has_table_privilege('ed_runtime', 'axiom_private.runtime_keys', 'SELECT')
     OR has_table_privilege('ed_runtime', 'axiom_private.pairing_challenges', 'SELECT')
     OR has_table_privilege('ed_runtime', 'axiom_private.workspace_grants', 'SELECT')
     OR has_table_privilege('ed_runtime', 'axiom_private.operator_audit_events', 'SELECT')
     OR has_table_privilege('ed_axiom_login', 'app.tenant_memberships', 'SELECT')
     OR has_table_privilege('ed_axiom_mailbox_owner', 'app.tenant_memberships', 'SELECT')
     OR has_table_privilege('ed_axiom_mailbox_owner', 'app.workspaces', 'SELECT')
     OR has_schema_privilege('ed_axiom_mailbox_owner', 'app', 'USAGE') THEN
    RAISE EXCEPTION 'Axiom operator or runtime roles gained direct application/Axiom table access';
  END IF;

  IF NOT has_function_privilege('ed_axiom_mailbox_owner',
       'app_private.verified_axiom_operator_subject(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('ed_runtime',
       'app_private.verified_axiom_operator_subject(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('ed_axiom_login',
       'app_private.verified_axiom_operator_subject(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('ed_nova_mailbox_login',
       'app_private.verified_axiom_operator_subject(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Axiom operator context verifier helper is exposed outside the trusted function owner';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_class AS relation
    JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
    WHERE namespace.nspname = 'axiom_private'
      AND relation.relname = 'operator_audit_events'
      AND relation.relrowsecurity
      AND relation.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'Axiom operator audit events are not FORCE ROW LEVEL SECURITY protected';
  END IF;
END;
$assert_operator_function_contract$;

ROLLBACK;
