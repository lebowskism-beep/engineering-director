-- Durable, workspace-scoped chat transcripts. Provider execution and handoff
-- transport are deliberately separate from transcript persistence.
BEGIN;

SET ROLE ed_table_owner;
GRANT CREATE ON SCHEMA app TO ed_table_owner;

CREATE TABLE app.chat_conversations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  created_by_subject text NOT NULL,
  title text NOT NULL DEFAULT 'New conversation'
    CHECK (length(title) BETWEEN 1 AND 200),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'archived')),
  next_sequence bigint NOT NULL DEFAULT 1 CHECK (next_sequence >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, id),
  FOREIGN KEY (tenant_id, workspace_id)
    REFERENCES app.workspaces (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT
);

CREATE TABLE app.chat_messages (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  sequence bigint NOT NULL CHECK (sequence >= 1),
  turn_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content text NOT NULL CHECK (length(content) BETWEEN 1 AND 24000),
  idempotency_key text,
  provenance jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(provenance) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, workspace_id, conversation_id)
    REFERENCES app.chat_conversations (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, conversation_id, sequence),
  UNIQUE (tenant_id, conversation_id, idempotency_key)
);

CREATE INDEX chat_conversations_workspace_updated_idx
  ON app.chat_conversations (tenant_id, workspace_id, updated_at DESC);
CREATE INDEX chat_messages_conversation_sequence_idx
  ON app.chat_messages (tenant_id, conversation_id, sequence ASC);

ALTER TABLE app.chat_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.chat_conversations FORCE ROW LEVEL SECURITY;
ALTER TABLE app.chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.chat_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY ed_table_owner_all ON app.chat_conversations
  FOR ALL TO ed_table_owner USING (true) WITH CHECK (true);
CREATE POLICY ed_table_owner_all ON app.chat_messages
  FOR ALL TO ed_table_owner USING (true) WITH CHECK (true);
RESET ROLE;

CREATE POLICY ed_runtime_chat_conversations_read ON app.chat_conversations
  FOR SELECT TO ed_runtime
  USING (app_private.context_allows_workspace_read(tenant_id, workspace_id));
CREATE POLICY ed_runtime_chat_conversations_update ON app.chat_conversations
  FOR UPDATE TO ed_runtime
  USING (app_private.context_allows_workspace(tenant_id, workspace_id) AND status = 'active')
  WITH CHECK (app_private.context_allows_workspace(tenant_id, workspace_id) AND status = 'active');
CREATE POLICY ed_runtime_chat_conversations_insert ON app.chat_conversations
  FOR INSERT TO ed_runtime
  WITH CHECK (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(created_by_subject)
  );
CREATE POLICY ed_runtime_chat_messages_read ON app.chat_messages
  FOR SELECT TO ed_runtime
  USING (app_private.context_allows_workspace_read(tenant_id, workspace_id));
CREATE POLICY ed_runtime_chat_messages_insert ON app.chat_messages
  FOR INSERT TO ed_runtime
  WITH CHECK (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND EXISTS (
      SELECT 1 FROM app.chat_conversations AS conversation
      WHERE conversation.tenant_id = chat_messages.tenant_id
        AND conversation.workspace_id = chat_messages.workspace_id
        AND conversation.id = chat_messages.conversation_id
        AND conversation.status = 'active'
    )
  );

REVOKE ALL ON app.chat_conversations, app.chat_messages FROM PUBLIC, ed_runtime;
GRANT SELECT, INSERT ON app.chat_conversations TO ed_runtime;
GRANT UPDATE (next_sequence, updated_at) ON app.chat_conversations TO ed_runtime;
GRANT SELECT, INSERT ON app.chat_messages TO ed_runtime;

SET ROLE ed_table_owner;
REVOKE CREATE ON SCHEMA app FROM ed_table_owner;
INSERT INTO app.schema_migrations (migration_id)
VALUES ('0030_durable_chat_conversations')
ON CONFLICT (migration_id) DO NOTHING;
RESET ROLE;

COMMIT;
