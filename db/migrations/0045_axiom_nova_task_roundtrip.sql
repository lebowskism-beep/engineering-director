-- Durable Nova-originated task enqueue and fenced local-runtime completion.
BEGIN;

SET ROLE ed_axiom_mailbox_owner;

ALTER TABLE axiom_private.request_nonces
  DROP CONSTRAINT request_nonces_route_check;
ALTER TABLE axiom_private.request_nonces
  ADD CONSTRAINT request_nonces_route_check
  CHECK (route IN (
    '/api/axiom/v1/send',
    '/api/axiom/v1/poll',
    '/api/axiom/v1/ack',
    '/api/axiom/v1/renew',
    '/api/axiom/v1/status',
    '/api/axiom/v1/result'
  ));

ALTER TABLE axiom_private.operator_audit_events
  DROP CONSTRAINT operator_audit_events_event_type_check;
ALTER TABLE axiom_private.operator_audit_events
  ADD CONSTRAINT operator_audit_events_event_type_check CHECK (event_type IN (
    'runtime.pairing_challenge_created',
    'runtime.paired',
    'workspace_grant.created',
    'workspace_grant.revoked',
    'runtime.paused',
    'runtime.resumed',
    'runtime.revoked',
    'runtime.key_rotation_challenge_created',
    'runtime.key_rotated',
    'runtime.key_retired',
    'runtime.task_enqueued'
  ));

CREATE UNIQUE INDEX messages_axiom_idempotency_idx
  ON axiom_private.messages(grant_id, recipient_runtime_id, idempotency_key)
  WHERE direction = 'to_axiom';

CREATE UNIQUE INDEX messages_axiom_task_id_idx
  ON axiom_private.messages((payload->>'taskId'))
  WHERE direction = 'to_axiom' AND payload->>'messageType' = 'task_request';

CREATE TABLE axiom_private.task_results (
  task_id uuid PRIMARY KEY,
  task_message_id uuid NOT NULL UNIQUE REFERENCES axiom_private.messages(message_id) ON DELETE RESTRICT,
  delivery_id uuid NOT NULL UNIQUE REFERENCES axiom_private.deliveries(delivery_id) ON DELETE RESTRICT,
  runtime_id uuid NOT NULL REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  grant_id uuid NOT NULL REFERENCES axiom_private.workspace_grants(grant_id) ON DELETE RESTRICT,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  correlation_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('succeeded', 'failed')),
  payload_bytes bytea NOT NULL CHECK (octet_length(payload_bytes) BETWEEN 2 AND 16384),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 16384),
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (grant_id, runtime_id, tenant_id, workspace_id)
    REFERENCES axiom_private.workspace_grants(grant_id, runtime_id, tenant_id, workspace_id)
    ON DELETE RESTRICT
);

ALTER TABLE axiom_private.task_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.task_results FORCE ROW LEVEL SECURITY;
CREATE POLICY task_results_owner_policy ON axiom_private.task_results
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
REVOKE ALL ON axiom_private.task_results FROM PUBLIC, ed_axiom_runtime, ed_axiom_login, ed_nova_mailbox_runtime, ed_nova_mailbox_login;

CREATE FUNCTION axiom_private.operator_enqueue_task(
  p_tenant_id uuid,
  p_workspace_id uuid,
  p_runtime_id uuid,
  p_grant_id uuid,
  p_task_id uuid,
  p_correlation_id uuid,
  p_idempotency_key uuid,
  p_payload_bytes bytea,
  p_payload jsonb,
  p_payload_sha256 text
)
RETURNS TABLE (message_id uuid, delivery_id uuid, task_id uuid, correlation_id uuid, expires_at timestamptz, created boolean, replayed boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, pg_temp
AS $operator_enqueue_task$
DECLARE
  actor_subject text;
  runtime_status text;
  grant_row axiom_private.workspace_grants%ROWTYPE;
  message_value uuid := gen_random_uuid();
  delivery_value uuid := gen_random_uuid();
  existing_row record;
  issued_ms numeric;
  expires_ms numeric;
  now_ms numeric := extract(epoch FROM clock_timestamp()) * 1000;
BEGIN
  actor_subject := app_private.verified_axiom_operator_subject(p_tenant_id, p_workspace_id);
  IF actor_subject IS NULL THEN
    RAISE EXCEPTION 'Workspace owner/admin approval is required' USING ERRCODE = '42501';
  END IF;
  IF p_runtime_id IS NULL OR p_grant_id IS NULL OR p_task_id IS NULL
     OR p_correlation_id IS NULL OR p_idempotency_key IS NULL
     OR p_payload_bytes IS NULL OR octet_length(p_payload_bytes) NOT BETWEEN 2 AND 16384
     OR p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object'
     OR p_payload_sha256 IS NULL OR p_payload_sha256 !~ '^[0-9a-f]{64}$'
     OR convert_from(p_payload_bytes, 'UTF8')::jsonb <> p_payload
     OR encode(pg_catalog.sha256(p_payload_bytes), 'hex') <> p_payload_sha256
     OR p_payload->>'messageType' IS DISTINCT FROM 'task_request'
     OR jsonb_typeof(p_payload->'protocolVersion') IS DISTINCT FROM 'number'
     OR jsonb_typeof(p_payload->'issuedAt') IS DISTINCT FROM 'number'
     OR jsonb_typeof(p_payload->'expiresAt') IS DISTINCT FROM 'number'
     OR jsonb_typeof(p_payload->'prompt') IS DISTINCT FROM 'string'
     OR p_payload->>'protocolVersion' IS DISTINCT FROM '1'
     OR p_payload->>'grantId' IS DISTINCT FROM p_grant_id::text
     OR p_payload->>'taskId' IS DISTINCT FROM p_task_id::text
     OR p_payload->>'correlationId' IS DISTINCT FROM p_correlation_id::text
     OR p_payload->>'idempotencyKey' IS DISTINCT FROM p_idempotency_key::text
     OR length(coalesce(p_payload->>'prompt', '')) NOT BETWEEN 1 AND 6000
 THEN
    RAISE EXCEPTION 'Nova task payload is invalid' USING ERRCODE = '22023';
  END IF;
  BEGIN
    issued_ms := (p_payload->>'issuedAt')::numeric;
    expires_ms := (p_payload->>'expiresAt')::numeric;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Nova task timestamps are invalid' USING ERRCODE = '22023';
  END;
  IF issued_ms IS NULL OR expires_ms IS NULL OR issued_ms < 0 OR trunc(issued_ms) <> issued_ms
     OR issued_ms > 9007199254740991 OR trunc(expires_ms) <> expires_ms
     OR expires_ms > 9007199254740991 OR expires_ms <= now_ms OR expires_ms <= issued_ms
     OR expires_ms > now_ms + 86400000 THEN
    RAISE EXCEPTION 'Nova task expiry must be within 24 hours' USING ERRCODE = '22023';
  END IF;

  SELECT rr.status INTO runtime_status
  FROM axiom_private.runtime_registry AS rr
  WHERE rr.runtime_id = p_runtime_id
  FOR SHARE;
  IF runtime_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Axiom runtime is not active' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO grant_row
  FROM axiom_private.workspace_grants AS wg
  WHERE wg.grant_id = p_grant_id
    AND wg.runtime_id = p_runtime_id
    AND wg.tenant_id = p_tenant_id
    AND wg.workspace_id = p_workspace_id
  FOR SHARE;
  IF NOT FOUND OR grant_row.status <> 'active'
     OR grant_row.expires_at <= clock_timestamp()
     OR NOT ('message.receive' = ANY(grant_row.capabilities)) THEN
    RAISE EXCEPTION 'Axiom runtime receive grant is not active for this workspace' USING ERRCODE = '42501';
  END IF;

  INSERT INTO axiom_private.messages (
    message_id, grant_id, tenant_id, workspace_id, direction,
    sender_runtime_id, recipient_runtime_id, correlation_id,
    idempotency_key, schema_version, payload_bytes, payload,
    payload_sha256, status, expires_at
  ) VALUES (
    message_value, p_grant_id, p_tenant_id, p_workspace_id, 'to_axiom',
    NULL, p_runtime_id, p_correlation_id, p_idempotency_key, 1,
    p_payload_bytes, p_payload, p_payload_sha256, 'pending',
    to_timestamp(expires_ms / 1000.0)
  )
  ON CONFLICT (grant_id, recipient_runtime_id, idempotency_key)
    WHERE direction = 'to_axiom'
  DO NOTHING;

  IF NOT FOUND THEN
    SELECT message.message_id, delivery.delivery_id, message.payload_sha256,
           message.correlation_id, message.payload->>'taskId' AS task_id, message.expires_at
    INTO existing_row
    FROM axiom_private.messages AS message
    JOIN axiom_private.deliveries AS delivery ON delivery.message_id = message.message_id
    WHERE message.direction = 'to_axiom'
      AND message.grant_id = p_grant_id
      AND message.recipient_runtime_id = p_runtime_id
      AND message.idempotency_key = p_idempotency_key
    FOR UPDATE OF message, delivery;
    IF NOT FOUND OR existing_row.correlation_id <> p_correlation_id
       OR existing_row.task_id <> p_task_id::text
       OR (SELECT message.payload->>'prompt' FROM axiom_private.messages AS message WHERE message.message_id = existing_row.message_id) <> p_payload->>'prompt' THEN
      RAISE EXCEPTION 'Nova task idempotency key conflicts with another payload' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT existing_row.message_id, existing_row.delivery_id, existing_row.task_id::uuid, existing_row.correlation_id, existing_row.expires_at, false, true;
    RETURN;
  END IF;

  INSERT INTO axiom_private.deliveries (
    delivery_id, message_id, recipient_kind, recipient_runtime_id, grant_id, status
  ) VALUES (
    delivery_value, message_value, 'axiom_runtime', p_runtime_id, p_grant_id, 'pending'
  );

  INSERT INTO axiom_private.operator_audit_events (
    tenant_id, workspace_id, actor_subject, runtime_id, grant_id,
    event_type, details
  ) VALUES (
    p_tenant_id, p_workspace_id, actor_subject, p_runtime_id, p_grant_id,
    'runtime.task_enqueued',
    jsonb_build_object('taskId', p_task_id, 'correlationId', p_correlation_id)
  );

  RETURN QUERY SELECT message_value, delivery_value, p_task_id, p_correlation_id, to_timestamp(expires_ms / 1000.0), true, false;
END;
$operator_enqueue_task$;

CREATE FUNCTION axiom_private.operator_get_task_result(
  p_tenant_id uuid,
  p_workspace_id uuid,
  p_runtime_id uuid,
  p_task_id uuid
)
RETURNS TABLE (
  task_id uuid,
  correlation_id uuid,
  status text,
  output text,
  error text,
  model text,
  runtime_version text,
  completed_at bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, pg_temp
AS $operator_get_task_result$
DECLARE
  actor_subject text;
BEGIN
  actor_subject := app_private.verified_axiom_operator_subject(p_tenant_id, p_workspace_id);
  IF actor_subject IS NULL THEN
    RAISE EXCEPTION 'Workspace owner/admin access is required' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT p_task_id, message.correlation_id,
         coalesce(result.status, CASE WHEN message.expires_at <= clock_timestamp() THEN 'expired' ELSE message.status END),
         result.payload->>'output', result.payload->>'error',
         result.payload->>'model', result.payload->>'runtimeVersion',
         (result.payload->>'completedAt')::bigint
  FROM axiom_private.messages AS message
  LEFT JOIN axiom_private.task_results AS result
    ON result.task_message_id = message.message_id
  WHERE message.direction = 'to_axiom'
    AND message.recipient_runtime_id = p_runtime_id
    AND message.tenant_id = p_tenant_id
    AND message.workspace_id = p_workspace_id
    AND message.payload->>'taskId' = p_task_id::text;
END;
$operator_get_task_result$;

CREATE FUNCTION axiom_private.complete_task_for_axiom(
  p_runtime_id uuid,
  p_key_id text,
  p_request_id uuid,
  p_nonce text,
  p_body_sha256 text,
  p_grant_id uuid,
  p_delivery_id uuid,
  p_lease_token text,
  p_fencing_generation bigint,
  p_payload_bytes bytea,
  p_payload jsonb,
  p_payload_sha256 text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private
AS $complete_task_for_axiom$
DECLARE
  runtime_state text;
  key_state text;
  grant_row axiom_private.workspace_grants%ROWTYPE;
  message_row axiom_private.messages%ROWTYPE;
  delivery_row axiom_private.deliveries%ROWTYPE;
  nonce_row axiom_private.request_nonces%ROWTYPE;
  inserted_nonce boolean := false;
  task_id_value uuid;
  correlation_id_value uuid;
BEGIN
  IF p_runtime_id IS NULL OR p_key_id IS NULL OR length(p_key_id) NOT BETWEEN 1 AND 128
     OR p_request_id IS NULL OR p_nonce IS NULL OR p_nonce !~ '^[A-Za-z0-9_-]{22,128}$'
     OR p_body_sha256 IS NULL OR p_body_sha256 !~ '^[0-9a-f]{64}$'
     OR p_grant_id IS NULL OR p_delivery_id IS NULL
     OR p_lease_token IS NULL OR length(p_lease_token) <> 72
     OR p_fencing_generation IS NULL OR p_fencing_generation < 1
     OR p_payload_bytes IS NULL OR octet_length(p_payload_bytes) NOT BETWEEN 2 AND 16384
     OR p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object'
     OR p_payload_sha256 IS NULL OR p_payload_sha256 !~ '^[0-9a-f]{64}$'
     OR convert_from(p_payload_bytes, 'UTF8')::jsonb <> p_payload
     OR encode(pg_catalog.sha256(p_payload_bytes), 'hex') <> p_payload_sha256
     OR p_payload->>'messageType' IS DISTINCT FROM 'task_result'
     OR jsonb_typeof(p_payload->'protocolVersion') IS DISTINCT FROM 'number'
     OR jsonb_typeof(p_payload->'completedAt') IS DISTINCT FROM 'number'
     OR jsonb_typeof(p_payload->'taskId') IS DISTINCT FROM 'string'
     OR jsonb_typeof(p_payload->'correlationId') IS DISTINCT FROM 'string'
     OR p_payload->>'protocolVersion' IS DISTINCT FROM '1'
     OR p_payload->>'status' IS NULL OR p_payload->>'status' NOT IN ('succeeded', 'failed')
     OR length(coalesce(p_payload->>'runtimeVersion', '')) NOT BETWEEN 1 AND 80
     OR length(coalesce(p_payload->>'model', '')) NOT BETWEEN 1 AND 120
     OR (p_payload->>'status' = 'succeeded' AND length(coalesce(p_payload->>'output', '')) NOT BETWEEN 1 AND 10000)
     OR (p_payload->>'status' = 'failed' AND length(coalesce(p_payload->>'error', '')) NOT BETWEEN 1 AND 1000)
     OR p_payload->>'completedAt' IS NULL THEN
    RAISE EXCEPTION 'Axiom task completion request is invalid' USING ERRCODE = '22023';
  END IF;

  BEGIN
    IF (p_payload->>'completedAt')::numeric < 0
       OR (p_payload->>'completedAt')::numeric > 9007199254740991
       OR trunc((p_payload->>'completedAt')::numeric) <> (p_payload->>'completedAt')::numeric THEN
      RAISE EXCEPTION 'Task completion timestamp is out of range';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Axiom task completion timestamp is invalid' USING ERRCODE = '22023';
  END;

  BEGIN
    task_id_value := (p_payload->>'taskId')::uuid;
    correlation_id_value := (p_payload->>'correlationId')::uuid;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Axiom task result identity is invalid' USING ERRCODE = '22023';
  END;

  PERFORM 1
  FROM axiom_private.deliveries AS delivery
  JOIN axiom_private.messages AS message ON message.message_id = delivery.message_id
  WHERE delivery.delivery_id = p_delivery_id
    AND delivery.grant_id = p_grant_id
    AND delivery.recipient_kind = 'axiom_runtime'
    AND delivery.recipient_runtime_id = p_runtime_id
    AND message.direction = 'to_axiom'
    AND message.recipient_runtime_id = p_runtime_id
    AND message.grant_id = p_grant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Axiom task delivery does not exist' USING ERRCODE = '55000';
  END IF;

  SELECT runtime.status INTO runtime_state
  FROM axiom_private.runtime_registry AS runtime
  WHERE runtime.runtime_id = p_runtime_id FOR SHARE;
  IF NOT FOUND OR runtime_state <> 'active' THEN
    RAISE EXCEPTION 'Axiom runtime is not active' USING ERRCODE = '42501';
  END IF;

  SELECT runtime_key.status INTO key_state
  FROM axiom_private.runtime_keys AS runtime_key
  WHERE runtime_key.runtime_id = p_runtime_id AND runtime_key.key_id = p_key_id FOR SHARE;
  IF NOT FOUND OR key_state <> 'active' THEN
    RAISE EXCEPTION 'Axiom runtime key is not active' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO grant_row
  FROM axiom_private.workspace_grants AS workspace_grant
  WHERE workspace_grant.grant_id = p_grant_id
    AND workspace_grant.runtime_id = p_runtime_id
  FOR SHARE;
  IF NOT FOUND OR grant_row.status <> 'active'
     OR grant_row.expires_at <= clock_timestamp()
     OR NOT ('message.receive' = ANY(grant_row.capabilities)) THEN
    RAISE EXCEPTION 'Axiom receive grant is not active' USING ERRCODE = '42501';
  END IF;

  INSERT INTO axiom_private.request_nonces(
    runtime_id, key_id, request_id, nonce, route, body_sha256, expires_at
  ) VALUES (
    p_runtime_id, p_key_id, p_request_id, p_nonce,
    '/api/axiom/v1/result', p_body_sha256, clock_timestamp() + interval '10 minutes'
  )
  ON CONFLICT DO NOTHING
  RETURNING true INTO inserted_nonce;

  IF NOT COALESCE(inserted_nonce, false) THEN
    SELECT * INTO nonce_row
    FROM axiom_private.request_nonces AS nonce
    WHERE nonce.runtime_id = p_runtime_id
      AND (nonce.nonce = p_nonce OR nonce.request_id = p_request_id)
    FOR UPDATE;
    IF NOT FOUND OR nonce_row.key_id <> p_key_id
       OR nonce_row.request_id <> p_request_id OR nonce_row.nonce <> p_nonce
       OR nonce_row.route <> '/api/axiom/v1/result'
       OR nonce_row.body_sha256 <> p_body_sha256
       OR nonce_row.expires_at <= clock_timestamp()
       OR nonce_row.message_id IS NULL THEN
      RAISE EXCEPTION 'Axiom task completion replay or identifier collision' USING ERRCODE = '23505';
    END IF;
    RETURN task_id_value;
  END IF;

  SELECT * INTO message_row
  FROM axiom_private.messages AS message
  WHERE message.message_id = (
    SELECT delivery.message_id FROM axiom_private.deliveries AS delivery
    WHERE delivery.delivery_id = p_delivery_id
  )
  FOR UPDATE;
  IF NOT FOUND OR message_row.status <> 'claimed'
     OR message_row.expires_at <= clock_timestamp()
     OR message_row.payload->>'messageType' <> 'task_request'
     OR message_row.payload->>'taskId' <> task_id_value::text
     OR message_row.correlation_id <> correlation_id_value THEN
    RAISE EXCEPTION 'Axiom task no longer matches its claimed delivery' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO delivery_row
  FROM axiom_private.deliveries AS delivery
  WHERE delivery.delivery_id = p_delivery_id FOR UPDATE;
  IF NOT FOUND OR delivery_row.status <> 'leased'
     OR delivery_row.fencing_generation <> p_fencing_generation
     OR delivery_row.lease_token_sha256 IS DISTINCT FROM encode(
       pg_catalog.sha256(convert_to(p_lease_token, 'UTF8')), 'hex'
     )
     OR delivery_row.lease_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Axiom task delivery lease was lost' USING ERRCODE = '55000';
  END IF;

  INSERT INTO axiom_private.task_results (
    task_id, task_message_id, delivery_id, runtime_id, grant_id,
    tenant_id, workspace_id, correlation_id, status,
    payload_bytes, payload, payload_sha256
  ) VALUES (
    task_id_value, message_row.message_id, p_delivery_id, p_runtime_id, p_grant_id,
    message_row.tenant_id, message_row.workspace_id, correlation_id_value,
    p_payload->>'status', p_payload_bytes, p_payload, p_payload_sha256
  );

  UPDATE axiom_private.deliveries
  SET status = 'acked', lease_token_sha256 = NULL, lease_expires_at = NULL,
      completed_at = clock_timestamp()
  WHERE delivery_id = p_delivery_id;
  UPDATE axiom_private.messages
  SET status = 'completed', updated_at = clock_timestamp()
  WHERE message_id = message_row.message_id;
  UPDATE axiom_private.request_nonces
  SET message_id = message_row.message_id
  WHERE runtime_id = p_runtime_id AND nonce = p_nonce;

  RETURN task_id_value;
END;
$complete_task_for_axiom$;

REVOKE ALL ON FUNCTION axiom_private.operator_enqueue_task(uuid, uuid, uuid, uuid, uuid, uuid, uuid, bytea, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION axiom_private.operator_get_task_result(uuid, uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION axiom_private.complete_task_for_axiom(uuid, text, uuid, text, text, uuid, uuid, text, bigint, bytea, jsonb, text)
  FROM PUBLIC, ed_axiom_login, ed_nova_mailbox_runtime, ed_nova_mailbox_login;

GRANT USAGE ON SCHEMA axiom_private TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.operator_enqueue_task(uuid, uuid, uuid, uuid, uuid, uuid, uuid, bytea, jsonb, text) TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.operator_get_task_result(uuid, uuid, uuid, uuid) TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.complete_task_for_axiom(uuid, text, uuid, text, text, uuid, uuid, text, bigint, bytea, jsonb, text)
  TO ed_axiom_runtime;

RESET ROLE;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0045_axiom_nova_task_roundtrip')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
 THEN
    RAISE EXCEPTION 'Axiom task completion request is invalid' USING ERRCODE = '22023';
  END IF;

  BEGIN
    task_id_value := (p_payload->>'taskId')::uuid;
    correlation_id_value := (p_payload->>'correlationId')::uuid;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Axiom task result identity is invalid' USING ERRCODE = '22023';
  END;

  PERFORM 1
  FROM axiom_private.deliveries AS delivery
  JOIN axiom_private.messages AS message ON message.message_id = delivery.message_id
  WHERE delivery.delivery_id = p_delivery_id
    AND delivery.grant_id = p_grant_id
    AND delivery.recipient_kind = 'axiom_runtime'
    AND delivery.recipient_runtime_id = p_runtime_id
    AND message.direction = 'to_axiom'
    AND message.recipient_runtime_id = p_runtime_id
    AND message.grant_id = p_grant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Axiom task delivery does not exist' USING ERRCODE = '55000';
  END IF;

  SELECT runtime.status INTO runtime_state
  FROM axiom_private.runtime_registry AS runtime
  WHERE runtime.runtime_id = p_runtime_id FOR SHARE;
  IF NOT FOUND OR runtime_state <> 'active' THEN
    RAISE EXCEPTION 'Axiom runtime is not active' USING ERRCODE = '42501';
  END IF;

  SELECT runtime_key.status INTO key_state
  FROM axiom_private.runtime_keys AS runtime_key
  WHERE runtime_key.runtime_id = p_runtime_id AND runtime_key.key_id = p_key_id FOR SHARE;
  IF NOT FOUND OR key_state <> 'active' THEN
    RAISE EXCEPTION 'Axiom runtime key is not active' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO grant_row
  FROM axiom_private.workspace_grants AS workspace_grant
  WHERE workspace_grant.grant_id = p_grant_id
    AND workspace_grant.runtime_id = p_runtime_id
  FOR SHARE;
  IF NOT FOUND OR grant_row.status <> 'active'
     OR grant_row.expires_at <= clock_timestamp()
     OR NOT ('message.receive' = ANY(grant_row.capabilities)) THEN
    RAISE EXCEPTION 'Axiom receive grant is not active' USING ERRCODE = '42501';
  END IF;

  INSERT INTO axiom_private.request_nonces(
    runtime_id, key_id, request_id, nonce, route, body_sha256, expires_at
  ) VALUES (
    p_runtime_id, p_key_id, p_request_id, p_nonce,
    '/api/axiom/v1/result', p_body_sha256, clock_timestamp() + interval '10 minutes'
  )
  ON CONFLICT DO NOTHING
  RETURNING true INTO inserted_nonce;

  IF NOT COALESCE(inserted_nonce, false) THEN
    SELECT * INTO nonce_row
    FROM axiom_private.request_nonces AS nonce
    WHERE nonce.runtime_id = p_runtime_id
      AND (nonce.nonce = p_nonce OR nonce.request_id = p_request_id)
    FOR UPDATE;
    IF NOT FOUND OR nonce_row.key_id <> p_key_id
       OR nonce_row.request_id <> p_request_id OR nonce_row.nonce <> p_nonce
       OR nonce_row.route <> '/api/axiom/v1/result'
       OR nonce_row.body_sha256 <> p_body_sha256
       OR nonce_row.expires_at <= clock_timestamp()
       OR nonce_row.message_id IS NULL THEN
      RAISE EXCEPTION 'Axiom task completion replay or identifier collision' USING ERRCODE = '23505';
    END IF;
    RETURN task_id_value;
  END IF;

  SELECT * INTO message_row
  FROM axiom_private.messages AS message
  WHERE message.message_id = (
    SELECT delivery.message_id FROM axiom_private.deliveries AS delivery
    WHERE delivery.delivery_id = p_delivery_id
  )
  FOR UPDATE;
  IF NOT FOUND OR message_row.status <> 'claimed'
     OR message_row.expires_at <= clock_timestamp()
     OR message_row.payload->>'messageType' <> 'task_request'
     OR message_row.payload->>'taskId' <> task_id_value::text
     OR message_row.correlation_id <> correlation_id_value THEN
    RAISE EXCEPTION 'Axiom task no longer matches its claimed delivery' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO delivery_row
  FROM axiom_private.deliveries AS delivery
  WHERE delivery.delivery_id = p_delivery_id FOR UPDATE;
  IF NOT FOUND OR delivery_row.status <> 'leased'
     OR delivery_row.fencing_generation <> p_fencing_generation
     OR delivery_row.lease_token_sha256 IS DISTINCT FROM encode(
       pg_catalog.sha256(convert_to(p_lease_token, 'UTF8')), 'hex'
     )
     OR delivery_row.lease_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Axiom task delivery lease was lost' USING ERRCODE = '55000';
  END IF;

  INSERT INTO axiom_private.task_results (
    task_id, task_message_id, delivery_id, runtime_id, grant_id,
    tenant_id, workspace_id, correlation_id, status,
    payload_bytes, payload, payload_sha256
  ) VALUES (
    task_id_value, message_row.message_id, p_delivery_id, p_runtime_id, p_grant_id,
    message_row.tenant_id, message_row.workspace_id, correlation_id_value,
    p_payload->>'status', p_payload_bytes, p_payload, p_payload_sha256
  );

  UPDATE axiom_private.deliveries
  SET status = 'acked', lease_token_sha256 = NULL, lease_expires_at = NULL,
      completed_at = clock_timestamp()
  WHERE delivery_id = p_delivery_id;
  UPDATE axiom_private.messages
  SET status = 'completed', updated_at = clock_timestamp()
  WHERE message_id = message_row.message_id;
  UPDATE axiom_private.request_nonces
  SET message_id = message_row.message_id
  WHERE runtime_id = p_runtime_id AND nonce = p_nonce;

  RETURN task_id_value;
END;
$complete_task_for_axiom$;

REVOKE ALL ON FUNCTION axiom_private.operator_enqueue_task(uuid, uuid, uuid, uuid, uuid, uuid, uuid, bytea, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION axiom_private.operator_get_task_result(uuid, uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION axiom_private.complete_task_for_axiom(uuid, text, uuid, text, text, uuid, uuid, text, bigint, bytea, jsonb, text)
  FROM PUBLIC, ed_axiom_login, ed_nova_mailbox_runtime, ed_nova_mailbox_login;

GRANT USAGE ON SCHEMA axiom_private TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.operator_enqueue_task(uuid, uuid, uuid, uuid, uuid, uuid, uuid, bytea, jsonb, text) TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.operator_get_task_result(uuid, uuid, uuid, uuid) TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.complete_task_for_axiom(uuid, text, uuid, text, text, uuid, uuid, text, bigint, bytea, jsonb, text)
  TO ed_axiom_runtime;

RESET ROLE;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0045_axiom_nova_task_roundtrip')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
 THEN
    RAISE EXCEPTION 'Axiom task completion request is invalid' USING ERRCODE = '22023';
  END IF;

  BEGIN
    task_id_value := (p_payload->>'taskId')::uuid;
    correlation_id_value := (p_payload->>'correlationId')::uuid;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Axiom task result identity is invalid' USING ERRCODE = '22023';
  END;

  PERFORM 1
  FROM axiom_private.deliveries AS delivery
  JOIN axiom_private.messages AS message ON message.message_id = delivery.message_id
  WHERE delivery.delivery_id = p_delivery_id
    AND delivery.grant_id = p_grant_id
    AND delivery.recipient_kind = 'axiom_runtime'
    AND delivery.recipient_runtime_id = p_runtime_id
    AND message.direction = 'to_axiom'
    AND message.recipient_runtime_id = p_runtime_id
    AND message.grant_id = p_grant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Axiom task delivery does not exist' USING ERRCODE = '55000';
  END IF;

  SELECT runtime.status INTO runtime_state
  FROM axiom_private.runtime_registry AS runtime
  WHERE runtime.runtime_id = p_runtime_id FOR SHARE;
  IF NOT FOUND OR runtime_state <> 'active' THEN
    RAISE EXCEPTION 'Axiom runtime is not active' USING ERRCODE = '42501';
  END IF;

  SELECT runtime_key.status INTO key_state
  FROM axiom_private.runtime_keys AS runtime_key
  WHERE runtime_key.runtime_id = p_runtime_id AND runtime_key.key_id = p_key_id FOR SHARE;
  IF NOT FOUND OR key_state <> 'active' THEN
    RAISE EXCEPTION 'Axiom runtime key is not active' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO grant_row
  FROM axiom_private.workspace_grants AS workspace_grant
  WHERE workspace_grant.grant_id = p_grant_id
    AND workspace_grant.runtime_id = p_runtime_id
  FOR SHARE;
  IF NOT FOUND OR grant_row.status <> 'active'
     OR grant_row.expires_at <= clock_timestamp()
     OR NOT ('message.receive' = ANY(grant_row.capabilities)) THEN
    RAISE EXCEPTION 'Axiom receive grant is not active' USING ERRCODE = '42501';
  END IF;

  INSERT INTO axiom_private.request_nonces(
    runtime_id, key_id, request_id, nonce, route, body_sha256, expires_at
  ) VALUES (
    p_runtime_id, p_key_id, p_request_id, p_nonce,
    '/api/axiom/v1/result', p_body_sha256, clock_timestamp() + interval '10 minutes'
  )
  ON CONFLICT DO NOTHING
  RETURNING true INTO inserted_nonce;

  IF NOT COALESCE(inserted_nonce, false) THEN
    SELECT * INTO nonce_row
    FROM axiom_private.request_nonces AS nonce
    WHERE nonce.runtime_id = p_runtime_id
      AND (nonce.nonce = p_nonce OR nonce.request_id = p_request_id)
    FOR UPDATE;
    IF NOT FOUND OR nonce_row.key_id <> p_key_id
       OR nonce_row.request_id <> p_request_id OR nonce_row.nonce <> p_nonce
       OR nonce_row.route <> '/api/axiom/v1/result'
       OR nonce_row.body_sha256 <> p_body_sha256
       OR nonce_row.expires_at <= clock_timestamp()
       OR nonce_row.message_id IS NULL THEN
      RAISE EXCEPTION 'Axiom task completion replay or identifier collision' USING ERRCODE = '23505';
    END IF;
    RETURN task_id_value;
  END IF;

  SELECT * INTO message_row
  FROM axiom_private.messages AS message
  WHERE message.message_id = (
    SELECT delivery.message_id FROM axiom_private.deliveries AS delivery
    WHERE delivery.delivery_id = p_delivery_id
  )
  FOR UPDATE;
  IF NOT FOUND OR message_row.status <> 'claimed'
     OR message_row.expires_at <= clock_timestamp()
     OR message_row.payload->>'messageType' <> 'task_request'
     OR message_row.payload->>'taskId' <> task_id_value::text
     OR message_row.correlation_id <> correlation_id_value THEN
    RAISE EXCEPTION 'Axiom task no longer matches its claimed delivery' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO delivery_row
  FROM axiom_private.deliveries AS delivery
  WHERE delivery.delivery_id = p_delivery_id FOR UPDATE;
  IF NOT FOUND OR delivery_row.status <> 'leased'
     OR delivery_row.fencing_generation <> p_fencing_generation
     OR delivery_row.lease_token_sha256 IS DISTINCT FROM encode(
       pg_catalog.sha256(convert_to(p_lease_token, 'UTF8')), 'hex'
     )
     OR delivery_row.lease_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Axiom task delivery lease was lost' USING ERRCODE = '55000';
  END IF;

  INSERT INTO axiom_private.task_results (
    task_id, task_message_id, delivery_id, runtime_id, grant_id,
    tenant_id, workspace_id, correlation_id, status,
    payload_bytes, payload, payload_sha256
  ) VALUES (
    task_id_value, message_row.message_id, p_delivery_id, p_runtime_id, p_grant_id,
    message_row.tenant_id, message_row.workspace_id, correlation_id_value,
    p_payload->>'status', p_payload_bytes, p_payload, p_payload_sha256
  );

  UPDATE axiom_private.deliveries
  SET status = 'acked', lease_token_sha256 = NULL, lease_expires_at = NULL,
      completed_at = clock_timestamp()
  WHERE delivery_id = p_delivery_id;
  UPDATE axiom_private.messages
  SET status = 'completed', updated_at = clock_timestamp()
  WHERE message_id = message_row.message_id;
  UPDATE axiom_private.request_nonces
  SET message_id = message_row.message_id
  WHERE runtime_id = p_runtime_id AND nonce = p_nonce;

  RETURN task_id_value;
END;
$complete_task_for_axiom$;

REVOKE ALL ON FUNCTION axiom_private.operator_enqueue_task(uuid, uuid, uuid, uuid, uuid, uuid, uuid, bytea, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION axiom_private.operator_get_task_result(uuid, uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION axiom_private.complete_task_for_axiom(uuid, text, uuid, text, text, uuid, uuid, text, bigint, bytea, jsonb, text)
  FROM PUBLIC, ed_axiom_login, ed_nova_mailbox_runtime, ed_nova_mailbox_login;

GRANT USAGE ON SCHEMA axiom_private TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.operator_enqueue_task(uuid, uuid, uuid, uuid, uuid, uuid, uuid, bytea, jsonb, text) TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.operator_get_task_result(uuid, uuid, uuid, uuid) TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.complete_task_for_axiom(uuid, text, uuid, text, text, uuid, uuid, text, bigint, bytea, jsonb, text)
  TO ed_axiom_runtime;

RESET ROLE;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0045_axiom_nova_task_roundtrip')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
 THEN
    RAISE EXCEPTION 'Axiom task completion request is invalid' USING ERRCODE = '22023';
  END IF;

  BEGIN
    task_id_value := (p_payload->>'taskId')::uuid;
    correlation_id_value := (p_payload->>'correlationId')::uuid;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'Axiom task result identity is invalid' USING ERRCODE = '22023';
  END;

  PERFORM 1
  FROM axiom_private.deliveries AS delivery
  JOIN axiom_private.messages AS message ON message.message_id = delivery.message_id
  WHERE delivery.delivery_id = p_delivery_id
    AND delivery.grant_id = p_grant_id
    AND delivery.recipient_kind = 'axiom_runtime'
    AND delivery.recipient_runtime_id = p_runtime_id
    AND message.direction = 'to_axiom'
    AND message.recipient_runtime_id = p_runtime_id
    AND message.grant_id = p_grant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Axiom task delivery does not exist' USING ERRCODE = '55000';
  END IF;

  SELECT runtime.status INTO runtime_state
  FROM axiom_private.runtime_registry AS runtime
  WHERE runtime.runtime_id = p_runtime_id FOR SHARE;
  IF NOT FOUND OR runtime_state <> 'active' THEN
    RAISE EXCEPTION 'Axiom runtime is not active' USING ERRCODE = '42501';
  END IF;

  SELECT runtime_key.status INTO key_state
  FROM axiom_private.runtime_keys AS runtime_key
  WHERE runtime_key.runtime_id = p_runtime_id AND runtime_key.key_id = p_key_id FOR SHARE;
  IF NOT FOUND OR key_state <> 'active' THEN
    RAISE EXCEPTION 'Axiom runtime key is not active' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO grant_row
  FROM axiom_private.workspace_grants AS workspace_grant
  WHERE workspace_grant.grant_id = p_grant_id
    AND workspace_grant.runtime_id = p_runtime_id
  FOR SHARE;
  IF NOT FOUND OR grant_row.status <> 'active'
     OR grant_row.expires_at <= clock_timestamp()
     OR NOT ('message.receive' = ANY(grant_row.capabilities)) THEN
    RAISE EXCEPTION 'Axiom receive grant is not active' USING ERRCODE = '42501';
  END IF;

  INSERT INTO axiom_private.request_nonces(
    runtime_id, key_id, request_id, nonce, route, body_sha256, expires_at
  ) VALUES (
    p_runtime_id, p_key_id, p_request_id, p_nonce,
    '/api/axiom/v1/result', p_body_sha256, clock_timestamp() + interval '10 minutes'
  )
  ON CONFLICT DO NOTHING
  RETURNING true INTO inserted_nonce;

  IF NOT COALESCE(inserted_nonce, false) THEN
    SELECT * INTO nonce_row
    FROM axiom_private.request_nonces AS nonce
    WHERE nonce.runtime_id = p_runtime_id
      AND (nonce.nonce = p_nonce OR nonce.request_id = p_request_id)
    FOR UPDATE;
    IF NOT FOUND OR nonce_row.key_id <> p_key_id
       OR nonce_row.request_id <> p_request_id OR nonce_row.nonce <> p_nonce
       OR nonce_row.route <> '/api/axiom/v1/result'
       OR nonce_row.body_sha256 <> p_body_sha256
       OR nonce_row.expires_at <= clock_timestamp()
       OR nonce_row.message_id IS NULL THEN
      RAISE EXCEPTION 'Axiom task completion replay or identifier collision' USING ERRCODE = '23505';
    END IF;
    RETURN task_id_value;
  END IF;

  SELECT * INTO message_row
  FROM axiom_private.messages AS message
  WHERE message.message_id = (
    SELECT delivery.message_id FROM axiom_private.deliveries AS delivery
    WHERE delivery.delivery_id = p_delivery_id
  )
  FOR UPDATE;
  IF NOT FOUND OR message_row.status <> 'claimed'
     OR message_row.expires_at <= clock_timestamp()
     OR message_row.payload->>'messageType' <> 'task_request'
     OR message_row.payload->>'taskId' <> task_id_value::text
     OR message_row.correlation_id <> correlation_id_value THEN
    RAISE EXCEPTION 'Axiom task no longer matches its claimed delivery' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO delivery_row
  FROM axiom_private.deliveries AS delivery
  WHERE delivery.delivery_id = p_delivery_id FOR UPDATE;
  IF NOT FOUND OR delivery_row.status <> 'leased'
     OR delivery_row.fencing_generation <> p_fencing_generation
     OR delivery_row.lease_token_sha256 IS DISTINCT FROM encode(
       pg_catalog.sha256(convert_to(p_lease_token, 'UTF8')), 'hex'
     )
     OR delivery_row.lease_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Axiom task delivery lease was lost' USING ERRCODE = '55000';
  END IF;

  INSERT INTO axiom_private.task_results (
    task_id, task_message_id, delivery_id, runtime_id, grant_id,
    tenant_id, workspace_id, correlation_id, status,
    payload_bytes, payload, payload_sha256
  ) VALUES (
    task_id_value, message_row.message_id, p_delivery_id, p_runtime_id, p_grant_id,
    message_row.tenant_id, message_row.workspace_id, correlation_id_value,
    p_payload->>'status', p_payload_bytes, p_payload, p_payload_sha256
  );

  UPDATE axiom_private.deliveries
  SET status = 'acked', lease_token_sha256 = NULL, lease_expires_at = NULL,
      completed_at = clock_timestamp()
  WHERE delivery_id = p_delivery_id;
  UPDATE axiom_private.messages
  SET status = 'completed', updated_at = clock_timestamp()
  WHERE message_id = message_row.message_id;
  UPDATE axiom_private.request_nonces
  SET message_id = message_row.message_id
  WHERE runtime_id = p_runtime_id AND nonce = p_nonce;

  RETURN task_id_value;
END;
$complete_task_for_axiom$;

REVOKE ALL ON FUNCTION axiom_private.operator_enqueue_task(uuid, uuid, uuid, uuid, uuid, uuid, uuid, bytea, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION axiom_private.operator_get_task_result(uuid, uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION axiom_private.complete_task_for_axiom(uuid, text, uuid, text, text, uuid, uuid, text, bigint, bytea, jsonb, text)
  FROM PUBLIC, ed_axiom_login, ed_nova_mailbox_runtime, ed_nova_mailbox_login;

GRANT USAGE ON SCHEMA axiom_private TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.operator_enqueue_task(uuid, uuid, uuid, uuid, uuid, uuid, uuid, bytea, jsonb, text) TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.operator_get_task_result(uuid, uuid, uuid, uuid) TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.complete_task_for_axiom(uuid, text, uuid, text, text, uuid, uuid, text, bigint, bytea, jsonb, text)
  TO ed_axiom_runtime;

RESET ROLE;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0045_axiom_nova_task_roundtrip')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
