-- Exercise the atomic Axiom -> Nova send function through its restricted
-- runtime EXECUTE grant. Run after migrations 0032 and 0033 on disposable DB.
BEGIN;

SET ROLE ed_axiom_mailbox_owner;

DO $seed_axiom_sender$
DECLARE
  runtime_id uuid := '33000000-0000-4000-8000-000000000041';
  grant_id uuid := '44000000-0000-4000-8000-000000000041';
BEGIN
  INSERT INTO axiom_private.runtime_registry(runtime_id, display_label, status)
  VALUES (runtime_id, 'axiom-send-test', 'active');

  INSERT INTO axiom_private.runtime_keys(
    runtime_id, key_id, public_key_pem, fingerprint_sha256, status
  ) VALUES (
    runtime_id, 'test-key',
    '-----BEGIN PUBLIC KEY-----' || repeat('A', 64) || '-----END PUBLIC KEY-----',
    repeat('a', 64), 'active'
  );

  INSERT INTO axiom_private.workspace_grants(
    grant_id, runtime_id, tenant_id, workspace_id, capabilities,
    approved_by_subject, expires_at, status
  ) VALUES (
    grant_id, runtime_id,
    '11000000-0000-4000-8000-000000000041',
    '22000000-0000-4000-8000-000000000041',
    ARRAY['message.send', 'message.receive'], 'mailbox-send-test',
    clock_timestamp() + interval '1 day', 'active'
  );
END;
$seed_axiom_sender$;

RESET ROLE;
SET ROLE ed_axiom_runtime;

DO $assert_send_operation$
DECLARE
  runtime_id uuid := '33000000-0000-4000-8000-000000000041';
  grant_id uuid := '44000000-0000-4000-8000-000000000041';
  correlation_id uuid := '66000000-0000-4000-8000-000000000041';
  idempotency_key uuid := '77000000-0000-4000-8000-000000000041';
  request_id uuid := '99000000-0000-4000-8000-000000000041';
  payload_text text;
  payload_value jsonb;
  payload_digest text;
  modified_payload_bytes bytea;
  modified_payload_digest text;
  first_message uuid;
  second_message uuid;
  created_value boolean;
  replayed_value boolean;
  rejected boolean := false;
  digest_rejected boolean := false;
BEGIN
  payload_value := jsonb_build_object(
    'grantId', grant_id::text,
    'protocolVersion', 1,
    'messageType', 'self_assessment_request',
    'correlationId', correlation_id::text,
    'idempotencyKey', idempotency_key::text,
    'prompt', 'Report actual runtime capabilities and blockers.',
    'runtimeVersion', 'test',
    'reportedCapabilities', jsonb_build_array('message.send'),
    'observedAt', 1798675200000
  );
  payload_text := payload_value::text;
  payload_digest := encode(pg_catalog.sha256(convert_to(payload_text, 'UTF8')), 'hex');

  SELECT message_id, created, replayed
  INTO first_message, created_value, replayed_value
  FROM axiom_private.send_to_nova(
    runtime_id, 'test-key', request_id,
    'AAAAAAAAAAAAAAAAAAAAAA', payload_digest, grant_id,
    correlation_id, idempotency_key,
    convert_to(payload_text, 'UTF8'), payload_value, payload_digest
  );

  IF first_message IS NULL OR NOT created_value OR replayed_value THEN
    RAISE EXCEPTION 'first send did not create exactly one new message';
  END IF;

  SELECT message_id, created, replayed
  INTO second_message, created_value, replayed_value
  FROM axiom_private.send_to_nova(
    runtime_id, 'test-key', request_id,
    'AAAAAAAAAAAAAAAAAAAAAA', payload_digest, grant_id,
    correlation_id, idempotency_key,
    convert_to(payload_text, 'UTF8'), payload_value, payload_digest
  );

  IF second_message <> first_message OR created_value OR NOT replayed_value THEN
    RAISE EXCEPTION 'exact request retry was not idempotent';
  END IF;

  SELECT message_id, created, replayed
  INTO second_message, created_value, replayed_value
  FROM axiom_private.send_to_nova(
    runtime_id, 'test-key',
    '99000000-0000-4000-8000-000000000042',
    'BBBBBBBBBBBBBBBBBBBBBB', payload_digest, grant_id,
    correlation_id, idempotency_key,
    convert_to(payload_text, 'UTF8'), payload_value, payload_digest
  );

  IF second_message <> first_message OR created_value OR NOT replayed_value THEN
    RAISE EXCEPTION 'idempotency-key retry created a duplicate message';
  END IF;

  -- The database must hash the actual bytes, not trust two matching caller digests.
  BEGIN
    PERFORM * FROM axiom_private.send_to_nova(
      runtime_id, 'test-key',
      '99000000-0000-4000-8000-000000000044',
      'DDDDDDDDDDDDDDDDDDDDDD', repeat('e', 64), grant_id,
      correlation_id, idempotency_key,
      convert_to(payload_text, 'UTF8'), payload_value, repeat('e', 64)
    );
  EXCEPTION WHEN SQLSTATE '22023' THEN
    digest_rejected := true;
  END;
  IF NOT digest_rejected THEN
    RAISE EXCEPTION 'SQL send accepted a digest that does not match payload bytes';
  END IF;

  -- A correctly digested but byte-different retry must reach the idempotency check.
  modified_payload_bytes := convert_to(payload_text || ' ', 'UTF8');
  modified_payload_digest := encode(pg_catalog.sha256(modified_payload_bytes), 'hex');
  BEGIN
    PERFORM * FROM axiom_private.send_to_nova(
      runtime_id, 'test-key',
      '99000000-0000-4000-8000-000000000043',
      'CCCCCCCCCCCCCCCCCCCCCC', modified_payload_digest, grant_id,
      correlation_id, idempotency_key,
      modified_payload_bytes, payload_value, modified_payload_digest
    );
  EXCEPTION WHEN OTHERS THEN
    rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'idempotency key reuse with changed bytes was accepted';
  END IF;

END;
$assert_send_operation$;

RESET ROLE;
SET ROLE ed_axiom_mailbox_owner;
DO $assert_persisted_send$
DECLARE
  first_message uuid;
BEGIN
  SELECT m.message_id INTO first_message
  FROM axiom_private.messages m
  WHERE m.idempotency_key = '77000000-0000-4000-8000-000000000041'
    AND m.direction = 'to_nova';

  IF first_message IS NULL OR (
    SELECT count(*) FROM axiom_private.messages
    WHERE message_id = first_message AND direction = 'to_nova'
  ) <> 1 THEN
    RAISE EXCEPTION 'send did not persist exactly one outbound message';
  END IF;
  IF (SELECT count(*) FROM axiom_private.deliveries
      WHERE message_id = first_message AND recipient_kind = 'nova_service'
        AND status = 'pending') <> 1 THEN
    RAISE EXCEPTION 'send did not persist exactly one pending Nova delivery';
  END IF;
END;
$assert_persisted_send$;
RESET ROLE;
ROLLBACK;
