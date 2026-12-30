-- Verify the durable chat schema is protected and has the expected write boundary.
BEGIN;

DO $test$
DECLARE
  conversation_rls boolean;
  conversation_force_rls boolean;
  message_rls boolean;
  message_force_rls boolean;
  policy_count integer;
BEGIN
  SELECT relrowsecurity, relforcerowsecurity
    INTO conversation_rls, conversation_force_rls
  FROM pg_class
  WHERE oid = 'app.chat_conversations'::regclass;
  IF conversation_rls IS DISTINCT FROM true OR conversation_force_rls IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'chat_conversations must enable and force row-level security';
  END IF;

  SELECT relrowsecurity, relforcerowsecurity
    INTO message_rls, message_force_rls
  FROM pg_class
  WHERE oid = 'app.chat_messages'::regclass;
  IF message_rls IS DISTINCT FROM true OR message_force_rls IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'chat_messages must enable and force row-level security';
  END IF;

  SELECT count(*) INTO policy_count
  FROM pg_policies
  WHERE schemaname = 'app'
    AND tablename = 'chat_conversations'
    AND policyname IN (
      'ed_runtime_chat_conversations_read',
      'ed_runtime_chat_conversations_insert',
      'ed_runtime_chat_conversations_update',
      'ed_table_owner_all'
    );
  IF policy_count <> 4 THEN
    RAISE EXCEPTION 'chat_conversations is missing one or more required RLS policies';
  END IF;

  SELECT count(*) INTO policy_count
  FROM pg_policies
  WHERE schemaname = 'app'
    AND tablename = 'chat_messages'
    AND policyname IN (
      'ed_runtime_chat_messages_read',
      'ed_runtime_chat_messages_insert',
      'ed_table_owner_all'
    );
  IF policy_count <> 3 THEN
    RAISE EXCEPTION 'chat_messages is missing one or more required RLS policies';
  END IF;

  IF NOT has_table_privilege('ed_runtime', 'app.chat_conversations', 'SELECT')
     OR NOT has_table_privilege('ed_runtime', 'app.chat_conversations', 'INSERT')
     OR has_table_privilege('ed_runtime', 'app.chat_conversations', 'DELETE') THEN
    RAISE EXCEPTION 'chat_conversations runtime grants do not match the read/create-only boundary';
  END IF;

  IF NOT has_table_privilege('ed_runtime', 'app.chat_messages', 'SELECT')
     OR NOT has_table_privilege('ed_runtime', 'app.chat_messages', 'INSERT')
     OR has_table_privilege('ed_runtime', 'app.chat_messages', 'UPDATE')
     OR has_table_privilege('ed_runtime', 'app.chat_messages', 'DELETE') THEN
    RAISE EXCEPTION 'chat_messages runtime grants do not match the append-only boundary';
  END IF;

  IF NOT has_column_privilege('ed_runtime', 'app.chat_conversations', 'next_sequence', 'UPDATE')
     OR has_column_privilege('ed_runtime', 'app.chat_conversations', 'title', 'UPDATE')
     OR has_column_privilege('ed_runtime', 'app.chat_conversations', 'status', 'UPDATE') THEN
    RAISE EXCEPTION 'chat_conversations update grants must be limited to sequence allocation';
  END IF;
END;
$test$;

ROLLBACK;
