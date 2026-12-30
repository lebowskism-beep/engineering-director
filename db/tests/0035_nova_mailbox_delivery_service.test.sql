-- Verify Nova's isolated claim/renew/complete service lane and fencing.
-- Run after migrations 0032 through 0035 on a disposable database.
BEGIN;

DO $assert_nova_role_isolation$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_auth_members m
    JOIN pg_roles member_role ON member_role.oid = m.member
    JOIN pg_roles granted_role ON granted_role.oid = m.roleid
    WHERE member_role.rolname = 'ed_nova_mailbox_login'
      AND granted_role.rolname = 'ed_nova_mailbox_runtime'
      AND NOT m.admin_option
      AND m.inherit_option
      AND m.set_option
  ) THEN
    RAISE EXCEPTION 'Nova login must inherit its runtime role without ADMIN OPTION';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ed_nova_mailbox_runtime' AND NOT rolcanlogin AND NOT rolinherit)
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ed_nova_mailbox_login' AND rolcanlogin AND rolinherit)
     OR EXISTS (
       SELECT 1 FROM pg_auth_members m
       JOIN pg_roles member_role ON member_role.oid = m.member
       JOIN pg_roles granted_role ON granted_role.oid = m.roleid
       WHERE member_role.rolname = 'ed_nova_mailbox_runtime'
          OR (granted_role.rolname = 'ed_nova_mailbox_runtime' AND member_role.rolname <> 'ed_nova_mailbox_login')
          OR (member_role.rolname = 'ed_nova_mailbox_login' AND granted_role.rolname <> 'ed_nova_mailbox_runtime')
     ) THEN
    RAISE EXCEPTION 'Nova mailbox roles have unexpected inheritance or memberships';
  END IF;
END;
$assert_nova_role_isolation$;

SET ROLE ed_axiom_mailbox_owner;
DO $seed_nova_mailbox$
DECLARE
  runtime_value uuid := '33000000-0000-4000-8000-000000000061';
  grant_value uuid := '44000000-0000-4000-8000-000000000061';
  message_value uuid := '55000000-0000-4000-8000-000000000061';
  correlation_value uuid := '66000000-0000-4000-8000-000000000061';
  idempotency_value uuid := '77000000-0000-4000-8000-000000000061';
  payload_value jsonb;
  payload_text text;
BEGIN
  INSERT INTO axiom_private.runtime_registry(runtime_id, display_label, status)
  VALUES (runtime_value, 'nova-mailbox-test-runtime', 'active');

  INSERT INTO axiom_private.runtime_keys(
    runtime_id, key_id, public_key_pem, fingerprint_sha256, status
  ) VALUES (
    runtime_value, 'nova-test-key',
    '-----BEGIN PUBLIC KEY-----' || repeat('B', 64) || '-----END PUBLIC KEY-----',
    repeat('b', 64), 'active'
  );

  INSERT INTO axiom_private.workspace_grants(
    grant_id, runtime_id, tenant_id, workspace_id, capabilities,
    approved_by_subject, expires_at, status
  ) VALUES (
    grant_value, runtime_value,
    '11000000-0000-4000-8000-000000000061',
    '22000000-0000-4000-8000-000000000061',
    ARRAY['message.send', 'message.receive'], 'nova-mailbox-test',
    clock_timestamp() + interval '1 day', 'active'
  );

  payload_value := jsonb_build_object(
    'grantId', grant_value::text,
    'protocolVersion', 1,
    'messageType', 'self_assessment_request',
    'correlationId', correlation_value::text,
    'idempotencyKey', idempotency_value::text,
    'prompt', 'Report actual capabilities and blockers.',
    'runtimeVersion', 'test',
    'reportedCapabilities', jsonb_build_array('plan.decompose'),
    'observedAt', 1798675200000
  );
  payload_text := payload_value::text;

  INSERT INTO axiom_private.messages(
    message_id, grant_id, tenant_id, workspace_id, direction,
    sender_runtime_id, recipient_runtime_id, correlation_id, idempotency_key,
    schema_version, payload_bytes, payload, payload_sha256, expires_at
  ) VALUES (
    message_value, grant_value,
    '11000000-0000-4000-8000-000000000061',
    '22000000-0000-4000-8000-000000000061',
    'to_nova', runtime_value, NULL, correlation_value, idempotency_value,
    1, convert_to(payload_text, 'UTF8'), payload_value, repeat('c', 64),
    clock_timestamp() + interval '1 day'
  );

  INSERT INTO axiom_private.deliveries(
    delivery_id, message_id, recipient_kind, recipient_runtime_id, grant_id
  ) VALUES (
    '88000000-0000-4000-8000-000000000061',
    message_value, 'nova_service', NULL, grant_value
  );
END;
$seed_nova_mailbox$;
RESET ROLE;

SET ROLE ed_nova_mailbox_runtime;
DO $assert_first_claim$
DECLARE
  claim_row record;
  denied boolean := false;
BEGIN
  SELECT * INTO claim_row FROM axiom_private.claim_next_for_nova(30);
  IF NOT FOUND OR length(claim_row.lease_token) <> 72
     OR claim_row.fencing_generation <> 1
     OR claim_row.payload_bytes IS NULL THEN
    RAISE EXCEPTION 'Nova did not receive a bounded fenced delivery claim';
  END IF;
  PERFORM set_config('test.nova_first_token', claim_row.lease_token, true);
  PERFORM set_config('test.nova_first_generation', claim_row.fencing_generation::text, true);

  BEGIN
    PERFORM 1 FROM axiom_private.messages;
  EXCEPTION WHEN insufficient_privilege THEN
    denied := true;
  END;
  IF NOT denied THEN
    RAISE EXCEPTION 'Nova mailbox runtime received direct message table access';
  END IF;

  SELECT * INTO claim_row FROM axiom_private.claim_next_for_nova(30);
  IF FOUND THEN
    RAISE EXCEPTION 'Nova claimed a delivery while its prior lease was active';
  END IF;
END;
$assert_first_claim$;
RESET ROLE;

-- Simulate lease expiry as the isolated mailbox owner. The next claim must
-- rotate both token and generation, fencing the original worker attempt.
SET ROLE ed_axiom_mailbox_owner;
UPDATE axiom_private.deliveries
SET lease_expires_at = clock_timestamp() - interval '1 second'
WHERE delivery_id = '88000000-0000-4000-8000-000000000061';
RESET ROLE;

SET ROLE ed_nova_mailbox_runtime;
DO $assert_fenced_reclaim_and_reply$
DECLARE
  first_token text := current_setting('test.nova_first_token');
  first_generation bigint := current_setting('test.nova_first_generation')::bigint;
  claim_row record;
  stale_rejected boolean := false;
  renewed_until timestamptz;
  reply_value jsonb;
  reply_text text;
  reply_bytes bytea;
  reply_hash text;
  reply_id uuid;
BEGIN
  SELECT * INTO claim_row FROM axiom_private.claim_next_for_nova(30);
  IF NOT FOUND OR claim_row.fencing_generation <> 2
     OR claim_row.lease_token = first_token THEN
    RAISE EXCEPTION 'expired lease was not reclaimed with a new fencing generation';
  END IF;

  PERFORM set_config('test.nova_second_token', claim_row.lease_token, true);
  PERFORM set_config('test.nova_second_generation', claim_row.fencing_generation::text, true);

  BEGIN
    PERFORM axiom_private.renew_nova_lease(
      claim_row.delivery_id, first_token, first_generation, 30
    );
  EXCEPTION WHEN SQLSTATE '55000' THEN
    stale_rejected := true;
  END;
  IF NOT stale_rejected THEN
    RAISE EXCEPTION 'stale Nova lease renewal was accepted';
  END IF;

  renewed_until := axiom_private.renew_nova_lease(
    claim_row.delivery_id, claim_row.lease_token,
    claim_row.fencing_generation, 60
  );
  IF renewed_until <= clock_timestamp() THEN
    RAISE EXCEPTION 'valid Nova lease renewal did not extend the lease';
  END IF;

  reply_value := jsonb_build_object(
    'protocolVersion', 1,
    'messageType', 'self_assessment_response',
    'correlationId', claim_row.correlation_id::text,
    'runtimeVersion', 'nova-test',
    'capabilities', jsonb_build_array(),
    'blockers', jsonb_build_array('No Axiom runtime has been paired yet.'),
    'requiredTools', jsonb_build_array(),
    'requiredPermissions', jsonb_build_array(),
    'safeActionsAvailableNow', jsonb_build_array('Continue implementation in the draft branch.'),
    'proposedNextSteps', jsonb_build_array(),
    'confidence', 'high',
    'confidenceEvidence', jsonb_build_array('This is a database protocol fixture.')
  );
  reply_text := reply_value::text;
  reply_bytes := convert_to(reply_text, 'UTF8');
  reply_hash := encode(pg_catalog.sha256(reply_bytes), 'hex');

  reply_id := axiom_private.complete_nova_delivery(
    claim_row.delivery_id,
    claim_row.lease_token,
    claim_row.fencing_generation,
    reply_bytes,
    reply_value,
    reply_hash
  );
  IF reply_id IS NULL THEN
    RAISE EXCEPTION 'Nova completion did not create an Axiom reply';
  END IF;
  PERFORM set_config('test.nova_reply_message_id', reply_id::text, true);

  -- The old attempt cannot complete after the lease was reclaimed and the
  -- newer attempt completed.
  stale_rejected := false;
  BEGIN
    PERFORM axiom_private.complete_nova_delivery(
      claim_row.delivery_id,
      first_token,
      first_generation,
      reply_bytes,
      reply_value,
      reply_hash
    );
  EXCEPTION WHEN SQLSTATE '55000' THEN
    stale_rejected := true;
  END;
  IF NOT stale_rejected THEN
    RAISE EXCEPTION 'stale Nova completion was accepted';
  END IF;
END;
$assert_fenced_reclaim_and_reply$;
RESET ROLE;

SET ROLE ed_axiom_mailbox_owner;
DO $assert_nova_completion$
DECLARE
  reply_id uuid := current_setting('test.nova_reply_message_id')::uuid;
  reply_count integer;
BEGIN
  IF (SELECT status FROM axiom_private.messages
      WHERE message_id = '55000000-0000-4000-8000-000000000061') <> 'completed' THEN
    RAISE EXCEPTION 'outbound message was not completed';
  END IF;
  IF (SELECT status FROM axiom_private.deliveries
      WHERE delivery_id = '88000000-0000-4000-8000-000000000061') <> 'acked' THEN
    RAISE EXCEPTION 'Nova delivery was not acknowledged';
  END IF;
  SELECT count(*) INTO reply_count
  FROM axiom_private.messages AS message
  INNER JOIN axiom_private.deliveries AS delivery
    ON delivery.message_id = message.message_id
  WHERE message.message_id = reply_id
    AND message.direction = 'to_axiom'
    AND message.recipient_runtime_id = '33000000-0000-4000-8000-000000000061'
    AND message.correlation_id = '66000000-0000-4000-8000-000000000061'
    AND delivery.recipient_kind = 'axiom_runtime'
    AND delivery.status = 'pending';
  IF reply_count <> 1 THEN
    RAISE EXCEPTION 'Nova reply was not durably delivered to the Axiom runtime';
  END IF;
END;
$assert_nova_completion$;
RESET ROLE;
ROLLBACK;
