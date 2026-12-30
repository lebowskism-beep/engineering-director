-- Verify Axiom can claim and acknowledge only its own grant-bound inbox.
-- Run after migration 0036 against a disposable PostgreSQL database.
BEGIN;

SET ROLE ed_axiom_mailbox_owner;
DO $seed_axiom_inbox$
DECLARE
  runtime_value uuid := '33000000-0000-4000-8000-000000000081';
  grant_value uuid := '44000000-0000-4000-8000-000000000081';
  message_value uuid := '55000000-0000-4000-8000-000000000081';
  correlation_value uuid := '66000000-0000-4000-8000-000000000081';
  payload_value jsonb;
  payload_bytes_value bytea;
BEGIN
  INSERT INTO axiom_private.runtime_registry(runtime_id, display_label, status)
  VALUES (runtime_value, 'axiom-inbox-test-runtime', 'active');
  INSERT INTO axiom_private.runtime_keys(
    runtime_id, key_id, public_key_pem, fingerprint_sha256, status
  ) VALUES (
    runtime_value, 'inbox-test-key',
    '-----BEGIN PUBLIC KEY-----' || repeat('C', 64) || '-----END PUBLIC KEY-----',
    repeat('c', 64), 'active'
  );
  INSERT INTO axiom_private.workspace_grants(
    grant_id, runtime_id, tenant_id, workspace_id, capabilities,
    approved_by_subject, expires_at, status
  ) VALUES (
    grant_value, runtime_value,
    '11000000-0000-4000-8000-000000000081',
    '22000000-0000-4000-8000-000000000081',
    ARRAY['message.receive'], 'axiom-inbox-test',
    clock_timestamp() + interval '1 day', 'active'
  );

  payload_value := jsonb_build_object(
    'protocolVersion', 1,
    'messageType', 'self_assessment_response',
    'correlationId', correlation_value::text,
    'runtimeVersion', 'nova-test',
    'capabilities', jsonb_build_array(),
    'blockers', jsonb_build_array('Synthetic inbox fixture'),
    'requiredTools', jsonb_build_array(),
    'requiredPermissions', jsonb_build_array(),
    'safeActionsAvailableNow', jsonb_build_array('Acknowledge this test message'),
    'proposedNextSteps', jsonb_build_array(),
    'confidence', 'high',
    'confidenceEvidence', jsonb_build_array('Database fixture only')
  );
  payload_bytes_value := convert_to(payload_value::text, 'UTF8');

  INSERT INTO axiom_private.messages(
    message_id, grant_id, tenant_id, workspace_id, direction,
    sender_runtime_id, recipient_runtime_id, correlation_id, idempotency_key,
    schema_version, payload_bytes, payload, payload_sha256, expires_at
  ) VALUES (
    message_value, grant_value,
    '11000000-0000-4000-8000-000000000081',
    '22000000-0000-4000-8000-000000000081',
    'to_axiom', NULL, runtime_value, correlation_value, gen_random_uuid(),
    1, payload_bytes_value, payload_value,
    encode(pg_catalog.sha256(payload_bytes_value), 'hex'),
    clock_timestamp() + interval '1 day'
  );
  INSERT INTO axiom_private.deliveries(
    delivery_id, message_id, recipient_kind, recipient_runtime_id, grant_id
  ) VALUES (
    '88000000-0000-4000-8000-000000000081',
    message_value, 'axiom_runtime', runtime_value, grant_value
  );
END;
$seed_axiom_inbox$;
RESET ROLE;

DO $assert_function_boundary$
BEGIN
  IF NOT has_function_privilege(
    'ed_axiom_runtime',
    'axiom_private.claim_next_for_axiom(uuid,text,uuid,text,text,uuid,integer)',
    'EXECUTE'
  ) OR NOT has_function_privilege(
    'ed_axiom_runtime',
    'axiom_private.acknowledge_for_axiom(uuid,text,uuid,text,text,uuid,uuid,text,bigint)',
    'EXECUTE'
  ) OR has_function_privilege(
    'ed_nova_mailbox_runtime',
    'axiom_private.claim_next_for_axiom(uuid,text,uuid,text,text,uuid,integer)',
    'EXECUTE'
  ) OR has_function_privilege(
    'ed_nova_mailbox_runtime',
    'axiom_private.acknowledge_for_axiom(uuid,text,uuid,text,text,uuid,uuid,text,bigint)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Axiom inbox function privileges are not isolated';
  END IF;
END;
$assert_function_boundary$;

SET ROLE ed_axiom_runtime;
DO $assert_first_axiom_poll$
DECLARE
  claim_row record;
  denied boolean := false;
BEGIN
  SELECT * INTO claim_row
  FROM axiom_private.claim_next_for_axiom(
    '33000000-0000-4000-8000-000000000081',
    'inbox-test-key',
    '99000000-0000-4000-8000-000000000081',
    'AAAAAAAAAAAAAAAAAAAAAA',
    repeat('a', 64),
    '44000000-0000-4000-8000-000000000081',
    30
  );
  IF NOT FOUND OR claim_row.fencing_generation <> 1
     OR length(claim_row.lease_token) <> 72
     OR claim_row.correlation_id <> '66000000-0000-4000-8000-000000000081'
     OR claim_row.lease_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Axiom did not receive its correlated inbox message';
  END IF;
  PERFORM set_config('test.axiom_first_token', claim_row.lease_token, true);
  PERFORM set_config('test.axiom_first_generation', claim_row.fencing_generation::text, true);

  BEGIN
    PERFORM 1 FROM axiom_private.messages;
  EXCEPTION WHEN insufficient_privilege THEN
    denied := true;
  END;
  IF NOT denied THEN
    RAISE EXCEPTION 'Axiom runtime received direct mailbox table access';
  END IF;

  SELECT * INTO claim_row
  FROM axiom_private.claim_next_for_axiom(
    '33000000-0000-4000-8000-000000000081',
    'inbox-test-key',
    '99000000-0000-4000-8000-000000000082',
    'BBBBBBBBBBBBBBBBBBBBBB',
    repeat('b', 64),
    '44000000-0000-4000-8000-000000000081',
    30
  );
  IF FOUND THEN
    RAISE EXCEPTION 'Axiom claimed an inbox message while its first lease was active';
  END IF;
END;
$assert_first_axiom_poll$;
RESET ROLE;

SET ROLE ed_axiom_mailbox_owner;
UPDATE axiom_private.deliveries
SET lease_expires_at = clock_timestamp() - interval '1 second'
WHERE delivery_id = '88000000-0000-4000-8000-000000000081';
RESET ROLE;

SET ROLE ed_axiom_runtime;
DO $assert_axiom_fenced_ack$
DECLARE
  first_token text := current_setting('test.axiom_first_token');
  first_generation bigint := current_setting('test.axiom_first_generation')::bigint;
  claim_row record;
  stale_rejected boolean := false;
  acknowledged_id uuid;
BEGIN
  SELECT * INTO claim_row
  FROM axiom_private.claim_next_for_axiom(
    '33000000-0000-4000-8000-000000000081',
    'inbox-test-key',
    '99000000-0000-4000-8000-000000000083',
    'CCCCCCCCCCCCCCCCCCCCCC',
    repeat('c', 64),
    '44000000-0000-4000-8000-000000000081',
    30
  );
  IF NOT FOUND OR claim_row.fencing_generation <> 2
     OR claim_row.lease_token = first_token THEN
    RAISE EXCEPTION 'Axiom expired lease was not fenced on reclaim';
  END IF;

  BEGIN
    PERFORM axiom_private.acknowledge_for_axiom(
      '33000000-0000-4000-8000-000000000081',
      'inbox-test-key',
      '99000000-0000-4000-8000-000000000084',
      'DDDDDDDDDDDDDDDDDDDDDD',
      repeat('d', 64),
      '44000000-0000-4000-8000-000000000081',
      claim_row.delivery_id,
      first_token,
      first_generation
    );
  EXCEPTION WHEN SQLSTATE '55000' THEN
    stale_rejected := true;
  END;
  IF NOT stale_rejected THEN
    RAISE EXCEPTION 'Axiom accepted an acknowledgement from a stale lease';
  END IF;

  acknowledged_id := axiom_private.acknowledge_for_axiom(
    '33000000-0000-4000-8000-000000000081',
    'inbox-test-key',
    '99000000-0000-4000-8000-000000000085',
    'EEEEEEEEEEEEEEEEEEEEEE',
    repeat('e', 64),
    '44000000-0000-4000-8000-000000000081',
    claim_row.delivery_id,
    claim_row.lease_token,
    claim_row.fencing_generation
  );
  IF acknowledged_id <> claim_row.message_id THEN
    RAISE EXCEPTION 'Axiom acknowledgement returned the wrong message';
  END IF;

  IF axiom_private.acknowledge_for_axiom(
    '33000000-0000-4000-8000-000000000081',
    'inbox-test-key',
    '99000000-0000-4000-8000-000000000085',
    'EEEEEEEEEEEEEEEEEEEEEE',
    repeat('e', 64),
    '44000000-0000-4000-8000-000000000081',
    claim_row.delivery_id,
    claim_row.lease_token,
    claim_row.fencing_generation
  ) <> acknowledged_id THEN
    RAISE EXCEPTION 'Exact Axiom acknowledgement retry was not idempotent';
  END IF;
END;
$assert_axiom_fenced_ack$;
RESET ROLE;

SET ROLE ed_axiom_mailbox_owner;
DO $assert_axiom_inbox_persisted$
BEGIN
  IF (SELECT status FROM axiom_private.messages
      WHERE message_id = '55000000-0000-4000-8000-000000000081') <> 'completed'
     OR (SELECT status FROM axiom_private.deliveries
         WHERE delivery_id = '88000000-0000-4000-8000-000000000081') <> 'acked' THEN
    RAISE EXCEPTION 'Axiom acknowledgement did not atomically complete the inbox delivery';
  END IF;
  IF (SELECT count(*) FROM axiom_private.request_nonces
      WHERE runtime_id = '33000000-0000-4000-8000-000000000081'
        AND route = '/api/axiom/v1/poll') <> 3 THEN
    RAISE EXCEPTION 'Axiom poll request nonces were not consumed for both claims and the empty poll';
  END IF;
  IF (SELECT count(*) FROM axiom_private.request_nonces
      WHERE runtime_id = '33000000-0000-4000-8000-000000000081'
        AND route = '/api/axiom/v1/poll'
        AND message_id = '55000000-0000-4000-8000-000000000081') <> 2
     OR (SELECT count(*) FROM axiom_private.request_nonces
         WHERE runtime_id = '33000000-0000-4000-8000-000000000081'
           AND route = '/api/axiom/v1/poll'
           AND message_id IS NULL) <> 1 THEN
    RAISE EXCEPTION 'Axiom poll nonce-to-message binding is incorrect';
  END IF;
  IF (SELECT count(*) FROM axiom_private.request_nonces
      WHERE runtime_id = '33000000-0000-4000-8000-000000000081'
        AND route = '/api/axiom/v1/ack'
        AND message_id = '55000000-0000-4000-8000-000000000081') <> 1 THEN
    RAISE EXCEPTION 'Axiom acknowledgement nonce was not durably bound to the message';
  END IF;
END;
$assert_axiom_inbox_persisted$;
RESET ROLE;
ROLLBACK;
