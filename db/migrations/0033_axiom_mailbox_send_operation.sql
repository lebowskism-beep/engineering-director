-- First atomic Axiom -> Nova mailbox operation.
-- The HTTP layer verifies the Ed25519 signature before calling this function.
-- This function independently enforces runtime/key/grant state and atomically
-- consumes replay identifiers with the message and its delivery record.
BEGIN;

GRANT ed_axiom_mailbox_owner TO CURRENT_USER;
SET ROLE ed_axiom_mailbox_owner;

ALTER TABLE axiom_private.request_nonces
  ADD COLUMN message_id uuid REFERENCES axiom_private.messages(message_id) ON DELETE RESTRICT;

CREATE FUNCTION axiom_private.send_to_nova(
  p_runtime_id uuid,
  p_key_id text,
  p_request_id uuid,
  p_nonce text,
  p_body_sha256 text,
  p_grant_id uuid,
  p_correlation_id uuid,
  p_idempotency_key uuid,
  p_payload_bytes bytea,
  p_payload jsonb,
  p_payload_sha256 text
)
RETURNS TABLE(message_id uuid, created boolean, replayed boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private
AS $send_to_nova$
DECLARE
  runtime_status text;
  key_status text;
  grant_row axiom_private.workspace_grants%ROWTYPE;
  nonce_row axiom_private.request_nonces%ROWTYPE;
  existing_message axiom_private.messages%ROWTYPE;
  new_message_id uuid;
  inserted_nonce boolean := false;
BEGIN
  IF p_runtime_id IS NULL
     OR p_key_id IS NULL OR length(p_key_id) NOT BETWEEN 1 AND 128
     OR p_request_id IS NULL
     OR p_nonce IS NULL OR p_nonce !~ '^[A-Za-z0-9_-]{22,128}$'
     OR p_body_sha256 IS NULL OR p_body_sha256 !~ '^[0-9a-f]{64}$'
     OR p_grant_id IS NULL
     OR p_correlation_id IS NULL
     OR p_idempotency_key IS NULL
     OR p_payload_bytes IS NULL OR octet_length(p_payload_bytes) NOT BETWEEN 2 AND 16384
     OR p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object'
     OR p_payload_sha256 IS NULL OR p_payload_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid Axiom send request' USING ERRCODE = '22023';
  END IF;

  IF convert_from(p_payload_bytes, 'UTF8')::jsonb <> p_payload THEN
    RAISE EXCEPTION 'payload bytes and parsed payload disagree' USING ERRCODE = '22023';
  END IF;
  IF encode(pg_catalog.sha256(p_payload_bytes), 'hex') <> p_payload_sha256 THEN
    RAISE EXCEPTION 'payload byte digest does not match' USING ERRCODE = '22023';
  END IF;
  IF p_payload->>'grantId' IS DISTINCT FROM p_grant_id::text
     OR p_payload->>'protocolVersion' IS DISTINCT FROM '1'
     OR p_payload->>'messageType' IS DISTINCT FROM 'self_assessment_request'
     OR p_payload->>'correlationId' IS DISTINCT FROM p_correlation_id::text
     OR p_payload->>'idempotencyKey' IS DISTINCT FROM p_idempotency_key::text
     OR encode(pg_catalog.sha256(p_payload_bytes), 'hex') IS DISTINCT FROM p_body_sha256
     OR p_payload_sha256 IS DISTINCT FROM p_body_sha256 THEN
    RAISE EXCEPTION 'payload protocol fields do not match request' USING ERRCODE = '22023';
  END IF;

  -- Canonical lock order: runtime, key, then workspace grant.
  SELECT status INTO runtime_status
  FROM axiom_private.runtime_registry
  WHERE runtime_id = p_runtime_id
  FOR SHARE;
  IF NOT FOUND OR runtime_status <> 'active' THEN
    RAISE EXCEPTION 'Axiom runtime is not active' USING ERRCODE = '42501';
  END IF;

  SELECT status INTO key_status
  FROM axiom_private.runtime_keys
  WHERE runtime_id = p_runtime_id AND key_id = p_key_id
  FOR SHARE;
  IF NOT FOUND OR key_status <> 'active' THEN
    RAISE EXCEPTION 'Axiom runtime key is not active' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO grant_row
  FROM axiom_private.workspace_grants
  WHERE grant_id = p_grant_id AND runtime_id = p_runtime_id
  FOR SHARE;
  IF NOT FOUND
     OR grant_row.status <> 'active'
     OR grant_row.expires_at <= clock_timestamp()
     OR NOT ('message.send' = ANY(grant_row.capabilities))
     OR NOT ('message.receive' = ANY(grant_row.capabilities)) THEN
    RAISE EXCEPTION 'Axiom message-send grant is not active' USING ERRCODE = '42501';
  END IF;

  INSERT INTO axiom_private.request_nonces(
    runtime_id, key_id, request_id, nonce, route, body_sha256, expires_at
  ) VALUES (
    p_runtime_id, p_key_id, p_request_id, p_nonce,
    '/api/axiom/v1/send', p_body_sha256, clock_timestamp() + interval '10 minutes'
  )
  ON CONFLICT DO NOTHING
  RETURNING true INTO inserted_nonce;

  IF NOT COALESCE(inserted_nonce, false) THEN
    SELECT * INTO nonce_row
    FROM axiom_private.request_nonces
    WHERE runtime_id = p_runtime_id
      AND (nonce = p_nonce OR request_id = p_request_id)
    FOR UPDATE;

    IF NOT FOUND
       OR nonce_row.key_id <> p_key_id
       OR nonce_row.request_id <> p_request_id
       OR nonce_row.nonce <> p_nonce
       OR nonce_row.route <> '/api/axiom/v1/send'
       OR nonce_row.body_sha256 <> p_body_sha256
       OR nonce_row.expires_at <= clock_timestamp()
       OR nonce_row.message_id IS NULL THEN
      RAISE EXCEPTION 'Axiom request replay or identifier collision' USING ERRCODE = '23505';
    END IF;

    RETURN QUERY SELECT nonce_row.message_id, false, true;
    RETURN;
  END IF;

  -- Serialize idempotency-key decisions for this runtime/grant before
  -- checking or inserting the unique message row. The lock is transaction-scoped.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_runtime_id::text || ':' || p_grant_id::text || ':' || p_idempotency_key::text,
      0
    )
  );

  SELECT * INTO existing_message
  FROM axiom_private.messages
  WHERE grant_id = p_grant_id
    AND sender_runtime_id = p_runtime_id
    AND idempotency_key = p_idempotency_key
    AND direction = 'to_nova'
  FOR UPDATE;

  IF FOUND THEN
    IF existing_message.payload_sha256 <> p_payload_sha256
       OR existing_message.payload_bytes <> p_payload_bytes
       OR existing_message.correlation_id <> p_correlation_id THEN
      RAISE EXCEPTION 'Axiom idempotency key was reused with different content' USING ERRCODE = '23505';
    END IF;
    new_message_id := existing_message.message_id;
  ELSE
    new_message_id := gen_random_uuid();
    INSERT INTO axiom_private.messages(
      message_id, grant_id, tenant_id, workspace_id, direction,
      sender_runtime_id, recipient_runtime_id, correlation_id, idempotency_key,
      schema_version, payload_bytes, payload, payload_sha256, expires_at
    ) VALUES (
      new_message_id, p_grant_id, grant_row.tenant_id, grant_row.workspace_id, 'to_nova',
      p_runtime_id, NULL, p_correlation_id, p_idempotency_key,
      1, p_payload_bytes, p_payload, p_payload_sha256,
      clock_timestamp() + interval '24 hours'
    );

    INSERT INTO axiom_private.deliveries(
      delivery_id, message_id, recipient_kind, recipient_runtime_id, grant_id
    ) VALUES (
      gen_random_uuid(), new_message_id, 'nova_service', NULL, p_grant_id
    );
  END IF;

  UPDATE axiom_private.request_nonces
  SET message_id = new_message_id
  WHERE runtime_id = p_runtime_id AND nonce = p_nonce;

  RETURN QUERY SELECT new_message_id, existing_message.message_id IS NULL, existing_message.message_id IS NOT NULL;
END;
$send_to_nova$;

REVOKE ALL ON FUNCTION axiom_private.send_to_nova(
  uuid, text, uuid, text, text, uuid, uuid, uuid, bytea, jsonb, text
) FROM PUBLIC, ed_axiom_login;
GRANT EXECUTE ON FUNCTION axiom_private.send_to_nova(
  uuid, text, uuid, text, text, uuid, uuid, uuid, bytea, jsonb, text
) TO ed_axiom_runtime;

RESET ROLE;
REVOKE ed_axiom_mailbox_owner FROM CURRENT_USER;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0033_axiom_mailbox_send_operation')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
