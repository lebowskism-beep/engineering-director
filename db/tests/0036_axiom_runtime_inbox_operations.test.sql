-- Verify Axiom inbox claim and acknowledgement are runtime-bound and fenced.
-- Run after migration 0036 against disposable PostgreSQL.
BEGIN;

SET ROLE ed_axiom_mailbox_owner;
DO $seed_axiom_inbox$
DECLARE
  runtime_value uuid := '33000000-0000-4000-8000-000000000071';
  grant_value uuid := '44000000-0000-4000-8000-000000000071';
  message_value uuid := '55000000-0000-4000-8000-000000000071';
  correlation_value uuid := '66000000-0000-4000-8000-000000000071';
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
    '11000000-0000-4000-8000-000000000071',
    '22000000-0000-4000-8000-000000000071',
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
    '11000000-0000-4000-8000-000000000071',
    '22000000-0000-4000-8000-000000000071',
    'to_axiom', NULL, runtime_value, correlation_value,
    '77000000-0000-4000-8000-000000000071',
    1, payload_bytes_value, payload_value,
    encode(pg_catalog.sha256(payload_bytes_value), 'hex'),
    clock_timestamp() + interval '1 day'
  );
  INSERT INTO axiom_private.deliveries(
    delivery_id, message_id, recipient_kind, recipient_runtime_id, grant_id
  ) VALUES (
    '88000000-0000-4000-8000-000000000071',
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
DO $claim_and_ack$
DECLARE
  claim_row record;
  acked_message uuid;
  replayed_message uuid;
  stale_rejected boolean := false;
BEGIN
  SELECT * INTO claim_row
  FROM axiom_private.claim_next_for_axiom(
    '33000000-0000-4000-8000-000000000071',
    'inbox-test-key',
    '99000000-0000-4000-8000-000000000071',
    'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA71',
    repeat('a', 64),
    '44000000-0000-4000-8000-000000000071',
    60
  );
  IF NOT FOUND OR claim_row.delivery_id <> '88000000-0000-4000-8000-000000000071'
     OR claim_row.fencing_generation <> 1
     OR length(claim_row.lease_token) <> 72
     OR claim_row.correlation_id <> '66000000-0000-4000-8000-000000000071' THEN
    RAISE EXCEPTION 'Axiom did not claim its exact inbox delivery';
  END IF;
  PERFORM set_config('test.axiom_inbox_token', claim_row.lease_token, true);
  PERFORM set_config('test.axiom_inbox_generation', claim_row.fencing_generation::text, true);

  BEGIN
    PERFORM 1 FROM axiom_private.messages;
    RAISE EXCEPTION 'Axiom runtime unexpectedly read the message table';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  acked_message := axiom_private.acknowledge_for_axiom(
    '33000000-0000-4000-8000-000000000071',
    'inbox-test-key',
    '99000000-0000-4000-8000-000000000072',
    'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBB72',
    repeat('b', 64),
    '44000000-0000-4000-8000-000000000071',
    claim_row.delivery_id,
    claim_row.lease_token,
    claim_row.fencing_generation
  );
  IF acked_message <> claim_row.message_id THEN
    RAISE EXCEPTION 'Axiom acknowledgement returned the wrong message';
  END IF;

  replayed_message := axiom_private.acknowledge_for_axiom(
    '33000000-0000-4000-8000-000000000071',
    'inbox-test-key',
    '99000000-0000-4000-8000-000000000072',
    'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBB72',
    repeat('b', 64),
    '44000000-0000-4000-8000-000000000071',
    claim_row.delivery_id,
    claim_row.lease_token,
    claim_row.fencing_generation
  );
  IF replayed_message <> claim_row.message_id THEN
    RAISE EXCEPTION 'Exact acknowledgement retry was not idempotent';
  END IF;

  BEGIN
    PERFORM axiom_private.acknowledge_for_axiom(
      '33000000-0000-4000-8000-000000000071',
      'inbox-test-key',
      '99000000-0000-4000-8000-000000000073',
      'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCC73',
      repeat('c', 64),
      '44000000-0000-4000-8000-000000000071',
      claim_row.delivery_id,
      '00000000-0000-4000-8000-000000000000000000000000000000000000',
      claim_row.fencing_generation
    );
  EXCEPTION WHEN SQLSTATE '55000' THEN
    stale_rejected := true;
  END;
  IF NOT stale_rejected THEN
    RAISE EXCEPTION 'Axiom accepted a stale or incorrect delivery lease';
  END IF;
END;
$claim_and_ack$;
RESET ROLE;

SET ROLE ed_axiom_mailbox_owner;
DO $assert_terminal_state$
BEGIN
  IF (SELECT status FROM axiom_private.messages
      WHERE message_id = '55000000-0000-4000-8000-000000000071') <> 'completed'
     OR (SELECT status FROM axiom_private.deliveries
         WHERE delivery_id = '88000000-0000-4000-8000-000000000071') <> 'acked' THEN
    RAISE EXCEPTION 'Axiom acknowledgement did not atomically complete the inbox delivery';
  END IF;
END;
$assert_terminal_state$;
RESET ROLE;

ROLLBACK;
