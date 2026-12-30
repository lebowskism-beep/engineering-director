BEGIN;

DO $test$
DECLARE
  assignment_oid oid := 'app.nova_chat_assignments'::regclass;
  grants_oid oid := 'app.external_agent_grants'::regclass;
  policy_count integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class
    WHERE oid = assignment_oid AND relrowsecurity AND relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'Nova chat assignments must enforce row-level security';
  END IF;

  SELECT count(*) INTO policy_count
  FROM pg_policies
  WHERE schemaname = 'app' AND tablename = 'nova_chat_assignments'
    AND policyname IN (
      'ed_table_owner_all',
      'ed_runtime_nova_chat_assignments_read',
      'ed_runtime_nova_chat_assignments_insert',
      'ed_runtime_nova_chat_assignments_update'
    );
  IF policy_count <> 4 THEN
    RAISE EXCEPTION 'Nova chat assignment policies are incomplete';
  END IF;

  IF NOT has_table_privilege('ed_runtime', assignment_oid, 'SELECT')
     OR NOT has_table_privilege('ed_runtime', assignment_oid, 'INSERT')
     OR has_table_privilege('ed_runtime', assignment_oid, 'DELETE') THEN
    RAISE EXCEPTION 'Nova chat assignment runtime table privileges are incorrect';
  END IF;

  IF NOT has_column_privilege('ed_runtime', assignment_oid, 'result_payload', 'UPDATE')
     OR NOT has_column_privilege('ed_runtime', assignment_oid, 'claim_token_sha256', 'UPDATE')
     OR has_column_privilege('ed_runtime', assignment_oid, 'request_payload', 'UPDATE')
     OR has_column_privilege('ed_runtime', assignment_oid, 'oauth_client_id', 'UPDATE') THEN
    RAISE EXCEPTION 'Nova chat assignment update privileges are too broad or incomplete';
  END IF;

  IF NOT has_column_privilege('ed_runtime', grants_oid, 'capabilities', 'SELECT') THEN
    RAISE EXCEPTION 'External agent grants must remain readable by runtime';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = grants_oid
      AND conname = 'external_agent_grants_capabilities_check'
      AND pg_get_constraintdef(oid) LIKE '%nova.chat%'
  ) THEN
    RAISE EXCEPTION 'External agent grants must recognize the nova.chat capability';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = assignment_oid
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%assignmentId%'
      AND pg_get_constraintdef(oid) LIKE '%conversationId%'
      AND pg_get_constraintdef(oid) LIKE '%correlationId%'
      AND pg_get_constraintdef(oid) LIKE '%COALESCE%'
  ) THEN
    RAISE EXCEPTION 'Nova assignment payload identity must match its durable row identity';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM app.schema_migrations
    WHERE migration_id = '0031_nova_chat_assignments'
  ) THEN
    RAISE EXCEPTION 'Nova chat assignment migration did not record itself';
  END IF;
END;
$test$;

ROLLBACK;
