-- Durable, capability-scoped Nova chat handoff assignments.
-- This stores work for an explicitly approved OAuth client; it does not invoke
-- a model or provide a paid inference fallback.
BEGIN;

SET ROLE ed_table_owner;
GRANT CREATE ON SCHEMA app TO ed_table_owner;

ALTER TABLE app.external_agent_grants
  DROP CONSTRAINT external_agent_grants_capabilities_check;
ALTER TABLE app.external_agent_grants
  ADD CONSTRAINT external_agent_grants_capabilities_check
  CHECK (
    cardinality(capabilities) BETWEEN 1 AND 6
    AND capabilities <@ ARRAY[
      'project.read',
      'task.read',
      'artifact.read',
      'patch.submit',
      'project.control',
      'nova.chat'
    ]::text[]
  );

CREATE TABLE app.nova_chat_assignments (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  created_by_subject text NOT NULL,
  oauth_client_id text NOT NULL CHECK (
    length(oauth_client_id) BETWEEN 1 AND 255
    AND oauth_client_id = btrim(oauth_client_id)
    AND oauth_client_id !~ '[[:cntrl:]]'
  ),
  turn_id uuid NOT NULL,
  correlation_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (
    length(idempotency_key) BETWEEN 1 AND 200
    AND idempotency_key = btrim(idempotency_key)
    AND idempotency_key !~ '[[:cntrl:]]'
  ),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
  request_payload jsonb NOT NULL CHECK (jsonb_typeof(request_payload) = 'object'),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'claimed', 'completed', 'cancelled', 'expired')),
  result_payload jsonb CHECK (
    result_payload IS NULL OR jsonb_typeof(result_payload) = 'object'
  ),
  result_sha256 text CHECK (
    result_sha256 IS NULL OR result_sha256 ~ '^[0-9a-f]{64}$'
  ),
  claim_token_sha256 text CHECK (
    claim_token_sha256 IS NULL OR claim_token_sha256 ~ '^[0-9a-f]{64}$'
  ),
  claimed_at timestamptz,
  lease_expires_at timestamptz,
  expires_at timestamptz NOT NULL,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, workspace_id, conversation_id)
    REFERENCES app.chat_conversations (tenant_id, workspace_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  UNIQUE (tenant_id, conversation_id, idempotency_key),
  UNIQUE (tenant_id, workspace_id, id),
  CHECK (
    COALESCE(
      jsonb_typeof(request_payload->'assignmentId') = 'string'
      AND request_payload->>'assignmentId' = id::text
      AND jsonb_typeof(request_payload->'tenantId') = 'string'
      AND request_payload->>'tenantId' = tenant_id::text
      AND jsonb_typeof(request_payload->'workspaceId') = 'string'
      AND request_payload->>'workspaceId' = workspace_id::text
      AND jsonb_typeof(request_payload->'conversationId') = 'string'
      AND request_payload->>'conversationId' = conversation_id::text
      AND jsonb_typeof(request_payload->'turnId') = 'string'
      AND request_payload->>'turnId' = turn_id::text
      AND jsonb_typeof(request_payload->'correlationId') = 'string'
      AND request_payload->>'correlationId' = correlation_id::text
      AND jsonb_typeof(request_payload->'idempotencyKey') = 'string'
      AND request_payload->>'idempotencyKey' = idempotency_key
      AND request_payload->>'laneId' = 'nova-chat'
      AND request_payload->>'billingPolicy' = 'free-only',
      false
    )
  ),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '24 hours'),
  CHECK (
    (status = 'pending' AND claim_token_sha256 IS NULL AND lease_expires_at IS NULL
      AND result_payload IS NULL AND result_sha256 IS NULL AND completed_at IS NULL)
    OR
    (status = 'claimed' AND claim_token_sha256 IS NOT NULL AND claimed_at IS NOT NULL
      AND lease_expires_at IS NOT NULL AND result_payload IS NULL
      AND result_sha256 IS NULL AND completed_at IS NULL)
    OR
    (status = 'completed' AND result_payload IS NOT NULL AND result_sha256 IS NOT NULL
      AND completed_at IS NOT NULL)
    OR
    (status IN ('cancelled', 'expired') AND result_payload IS NULL
      AND result_sha256 IS NULL AND completed_at IS NULL)
  )
);

CREATE INDEX nova_chat_assignments_pending_idx
  ON app.nova_chat_assignments (tenant_id, workspace_id, oauth_client_id, expires_at)
  WHERE status IN ('pending', 'claimed');

ALTER TABLE app.nova_chat_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.nova_chat_assignments FORCE ROW LEVEL SECURITY;
CREATE POLICY ed_table_owner_all ON app.nova_chat_assignments
  FOR ALL TO ed_table_owner USING (true) WITH CHECK (true);
RESET ROLE;

CREATE POLICY ed_runtime_nova_chat_assignments_read ON app.nova_chat_assignments
  FOR SELECT TO ed_runtime
  USING (app_private.context_allows_workspace_read(tenant_id, workspace_id));
CREATE POLICY ed_runtime_nova_chat_assignments_insert ON app.nova_chat_assignments
  FOR INSERT TO ed_runtime
  WITH CHECK (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(created_by_subject)
    AND status = 'pending'
    AND EXISTS (
      SELECT 1 FROM app.chat_conversations AS conversation
      WHERE conversation.tenant_id = nova_chat_assignments.tenant_id
        AND conversation.workspace_id = nova_chat_assignments.workspace_id
        AND conversation.id = nova_chat_assignments.conversation_id
        AND conversation.created_by_subject = nova_chat_assignments.created_by_subject
        AND conversation.status = 'active'
    )
  );
CREATE POLICY ed_runtime_nova_chat_assignments_update ON app.nova_chat_assignments
  FOR UPDATE TO ed_runtime
  USING (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(created_by_subject)
    AND status IN ('pending', 'claimed')
  )
  WITH CHECK (
    app_private.context_allows_workspace(tenant_id, workspace_id)
    AND app_private.context_allows_subject(created_by_subject)
    AND status IN ('claimed', 'completed', 'cancelled', 'expired')
  );

REVOKE ALL ON app.nova_chat_assignments FROM PUBLIC, ed_runtime;
GRANT SELECT, INSERT ON app.nova_chat_assignments TO ed_runtime;
GRANT UPDATE (
  status, result_payload, result_sha256, claim_token_sha256,
  claimed_at, lease_expires_at, completed_at, updated_at
) ON app.nova_chat_assignments TO ed_runtime;

SET ROLE ed_table_owner;
REVOKE CREATE ON SCHEMA app FROM ed_table_owner;
INSERT INTO app.schema_migrations (migration_id)
VALUES ('0031_nova_chat_assignments')
ON CONFLICT (migration_id) DO NOTHING;
RESET ROLE;

COMMIT;
