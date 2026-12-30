-- Verify Axiom lease renewal is bound to runtime, grant, token and generation.
BEGIN;

SET ROLE ed_axiom_mailbox_owner;
DO $seed_axiom_renewal$
DECLARE
  runtime_value uuid := '33000000-0000-4000-8000-000000000072';
  grant_value uuid := '44000000-0000-4000-8000-000000000072';
  message_value uuid := '55000000-0000-4000-8000-000000000072';
  correlation_value uuid := '66000000-0000-4000-8000-000000000072';
  payload_value jsonb;
  payload_bytes_value bytea;
BEGIN
  INSERT INTO axiom_private.runtime_registry(runtime_id, display_label, status)
  VALUES (runtime_value, 'axiom-renew-test-runtime', 'active');
  INSERT INTO axiom_private.runtime_keys(
    runtime_id, key_id, public_key_pem, fingerprint_sha256, status
  ) VALUES (
    runtime_value, 'renew-test-key',
    '-----BEGIN PUBLIC KEY-----' || repeat('D', 64) || '-----END PUBLIC KEY-----',
    repeat('d', 64), 'active'
  );
  INSERT INTO axiom_private.workspace_grants(
    grant_id, runtime_id, tenant_id, workspace_id, capabilities,
    approved_by_subject, expires_at, status
  ) VALUES (
    grant_value, runtime_value,
    '11000000-0000-4000-8000-000000000072',
    '22000000-0000-4000-8000-000000000072',
    ARRAY['message.receive'], 'axiom-renew-test',
    clock_timestamp() + interval '1 day', 'active'
  );
  payload_value := jsonb_build_object(
    'protocolVersion', 1, 'messageType', 'self_assessment_response',
    'correlationId', correlation_value::text, 'runtimeVersion', 'nova-test',
    'capabilities', jsonb_build_array(), 'blockers', jsonb_build_array(),
    'requiredTools', jsonb_build_array(), 'requiredPermissions', jsonb_build_array(),
    'safeActionsAvailableNow', jsonb_build_array('Renew test lease'),
    'proposedNextSteps', jsonb_build_array(), 'confidence', 'high',
    'confidenceEvidence', jsonb_build_array('Synthetic fixture')
  );
  payload_bytes_value := convert_to(payload_value::text, 'UTF8');
  INSERT INTO axiom_private.messages(
    message_id, grant_id, tenant_id, workspace_id, direction,
    sender_runtime_id, recipient_runtime_id, correlation_id, idempotency_key,
    schema_version, payload_bytes, payload, payload_sha256, expires_at
  ) VALUES (
    message_value, grant_value,
    '11000000-0000-4000-8000-000000000072',
    '22000000-0000-4000-8000-000000000072',
    'to_axiom', NULL, runtime_value, correlation_value,
    '77000000-0000-4000-8000-000000000072',
    1, payload_bytes_value, payload_value,
    encode(pg_catalog.sha256(payload_bytes_value), 'hex'),
    clock_timestamp() + interval '1 day'
  );
  INSERT INTO axiom_private.deliveries(
    delivery_id, message_id, recipient_kind, recipient_runtime_id, grant_id
  ) VALUES (
    '88000000-0000-4000-8000-000000000072',
    message_value, 'axiom_runtime', runtime_value, grant_value
  );
END;
$seed_axiom_renewal$;
RESET ROLE;

SET ROLE ed_axiom_runtime;
DO $claim_renew_and_replay$
DECLARE
  claim_row record;
  first_expiry timestamptz;
  renewed_expiry timestamptz;
  replayed_expiry timestamptz;
  stale_rejected boolean := false;
BEGIN
  SELECT * INTO claim_row
  FROM axiom_private.claim_next_for_axiom(
    '33000000-0000-4000-8000-000000000072', 'renew-test-key',
    '99000000-0000-4000-8000-000000000074',
    'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA74', repeat('a', 64),
    '44000000-0000-4000-8000-000000000072', 30
  );
  IF NOT FOUND OR claim_row.fencing_generation <> 1 THEN
    RAISE EXCEPTION 'Axiom renewal fixture could not claim its delivery';
  END IF;

  SELECT lease_expires_at INTO first_expiry
  FROM axiom_private.deliveries
  WHERE delivery_id = claim_row.delivery_id;

  renewed_expiry := axiom_private.renew_for_axiom(
    '33000000-0000-4000-8000-000000000072', 'renew-test-key',
    '99000000-0000-4000-8000-000000000075',
    'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBB75', repeat('b', 64),
    '44000000-0000-4000-8000-000000000072',
    claim_row.delivery_id, claim_row.lease_token,
    claim_row.fencing_generation, 120
  );
  IF renewed_expiry <= first_expiry THEN
    RAISE EXCEPTION 'Axiom lease renewal did not extend the lease';
  END IF;

  replayed_expiry := axiom_private.renew_for_axiom(
    '33000000-0000-4000-8000-000000000072', 'renew-test-key',
    '99000000-0000-4000-8000-000000000075',
    'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBB75', repeat('b', 64),
    '44000000-0000-4000-8000-000000000072',
    claim_row.delivery_id, claim_row.lease_token,
    claim_row.fencing_generation, 120
  );
  IF replayed_expiry <> renewed_expiry THEN
    RAISE EXCEPTION 'Exact renewal retry was not idempotent';
  END IF;

  BEGIN
    PERFORM axiom_private.renew_for_axiom(
      '33000000-0000-4000-8000-000000000072', 'renew-test-key',
      '99000000-0000-4000-8000-000000000076',
      'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCC76', repeat('c', 64),
      '44000000-0000-4000-8000-000000000072',
      claim_row.delivery_id, repeat('0', 72),
      claim_row.fencing_generation, 120
    );
  EXCEPTION WHEN SQLSTATE '55000' THEN
    stale_rejected := true;
  END;
  IF NOT stale_rejected THEN
    RAISE EXCEPTION 'Axiom renewed a lease with an invalid token';
  END IF;
END;
$claim_renew_and_replay$;
RESET ROLE;

ROLLBACK;
