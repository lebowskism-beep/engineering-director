-- Qualify DML target columns that collide with RETURNS TABLE output variables.
BEGIN;

SET ROLE ed_axiom_mailbox_owner;

CREATE OR REPLACE FUNCTION axiom_private.operator_complete_pairing_challenge(
  p_tenant_id uuid,
  p_workspace_id uuid,
  p_challenge_id uuid
)
RETURNS TABLE (
  runtime_id uuid,
  display_label text,
  key_id text,
  fingerprint_sha256 text,
  status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, pg_temp
AS $operator_complete_pairing_challenge$
DECLARE
  actor_subject text;
  target_runtime_id uuid;
  target_key_id text;
  runtime_status text;
  key_status text;
  challenge_actor text;
  challenge_status text;
  challenge_expiry timestamptz;
  now_value timestamptz := clock_timestamp();
  audit_event text;
BEGIN
  actor_subject := app_private.verified_axiom_operator_subject(p_tenant_id, p_workspace_id);
  IF actor_subject IS NULL THEN
    RAISE EXCEPTION 'Workspace owner/admin approval is required' USING ERRCODE = '42501';
  END IF;

  SELECT pc.runtime_id, pc.key_id
  INTO target_runtime_id, target_key_id
  FROM axiom_private.pairing_challenges AS pc
  WHERE pc.challenge_id = p_challenge_id
    AND pc.tenant_id = p_tenant_id
    AND pc.workspace_id = p_workspace_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Axiom pairing challenge was not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT rr.status INTO runtime_status
  FROM axiom_private.runtime_registry AS rr
  WHERE rr.runtime_id = target_runtime_id
  FOR UPDATE;
  PERFORM 1
  FROM axiom_private.runtime_keys AS rk
  WHERE rk.runtime_id = target_runtime_id
  ORDER BY rk.key_id
  FOR UPDATE;
  SELECT rk.status INTO key_status
  FROM axiom_private.runtime_keys AS rk
  WHERE rk.runtime_id = target_runtime_id AND rk.key_id = target_key_id;
  SELECT pc.approved_by_subject, pc.status, pc.expires_at
  INTO challenge_actor, challenge_status, challenge_expiry
  FROM axiom_private.pairing_challenges AS pc
  WHERE pc.challenge_id = p_challenge_id
    AND pc.tenant_id = p_tenant_id
    AND pc.workspace_id = p_workspace_id
  FOR UPDATE;

  IF challenge_actor IS DISTINCT FROM actor_subject
     OR challenge_status IS DISTINCT FROM 'pending'
     OR challenge_expiry <= now_value
     OR runtime_status NOT IN ('pending', 'active')
     OR key_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'Axiom pairing challenge is expired, consumed, or no longer valid'
      USING ERRCODE = '55000';
  END IF;

  IF runtime_status = 'active' AND NOT EXISTS (
    SELECT 1 FROM axiom_private.runtime_keys AS existing_key
    WHERE existing_key.runtime_id = target_runtime_id
      AND existing_key.status = 'active'
      AND existing_key.key_id <> target_key_id
  ) THEN
    RAISE EXCEPTION 'Key rotation requires an existing active runtime key'
      USING ERRCODE = '55000';
  END IF;

  UPDATE axiom_private.pairing_challenges AS challenge
  SET status = 'consumed', consumed_at = now_value
  WHERE challenge.challenge_id = p_challenge_id;

  UPDATE axiom_private.runtime_keys AS key_row
  SET status = 'active'
  WHERE key_row.runtime_id = target_runtime_id AND key_row.key_id = target_key_id;

  IF runtime_status = 'pending' THEN
    UPDATE axiom_private.runtime_registry AS runtime_row
    SET status = 'active'
    WHERE runtime_row.runtime_id = target_runtime_id;
    audit_event := 'runtime.paired';
  ELSE
    audit_event := 'runtime.key_rotated';
  END IF;

  INSERT INTO axiom_private.operator_audit_events (
    tenant_id, workspace_id, actor_subject, runtime_id, event_type, details, created_at
  )
  SELECT p_tenant_id, p_workspace_id, actor_subject, target_runtime_id,
         audit_event,
         jsonb_build_object('keyId', target_key_id, 'fingerprintSha256', rk.fingerprint_sha256),
         now_value
  FROM axiom_private.runtime_keys AS rk
  WHERE rk.runtime_id = target_runtime_id AND rk.key_id = target_key_id;

  RETURN QUERY
  SELECT rr.runtime_id, rr.display_label, rk.key_id, rk.fingerprint_sha256, rr.status
  FROM axiom_private.runtime_registry AS rr
  JOIN axiom_private.runtime_keys AS rk ON rk.runtime_id = rr.runtime_id
  WHERE rr.runtime_id = target_runtime_id AND rk.key_id = target_key_id;
END;
$operator_complete_pairing_challenge$;


CREATE OR REPLACE FUNCTION axiom_private.operator_revoke_workspace_grant(
  p_tenant_id uuid,
  p_workspace_id uuid,
  p_grant_id uuid
)
RETURNS TABLE (
  grant_id uuid,
  runtime_id uuid,
  status text,
  revoked_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, pg_temp
AS $operator_revoke_workspace_grant$
DECLARE
  actor_subject text;
  target_runtime_id uuid;
  grant_status text;
  now_value timestamptz := clock_timestamp();
BEGIN
  actor_subject := app_private.verified_axiom_operator_subject(p_tenant_id, p_workspace_id);
  IF actor_subject IS NULL THEN
    RAISE EXCEPTION 'Workspace owner/admin approval is required' USING ERRCODE = '42501';
  END IF;

  SELECT grant_row.runtime_id INTO target_runtime_id
  FROM axiom_private.workspace_grants AS grant_row
  WHERE grant_row.grant_id = p_grant_id
    AND grant_row.tenant_id = p_tenant_id
    AND grant_row.workspace_id = p_workspace_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Axiom workspace grant was not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1
  FROM axiom_private.runtime_registry AS runtime_row
  WHERE runtime_row.runtime_id = target_runtime_id
  FOR UPDATE;

  SELECT grant_row.status INTO grant_status
  FROM axiom_private.workspace_grants AS grant_row
  WHERE grant_row.grant_id = p_grant_id
    AND grant_row.tenant_id = p_tenant_id
    AND grant_row.workspace_id = p_workspace_id
  FOR UPDATE;

  IF grant_status = 'revoked' THEN
    RETURN QUERY SELECT p_grant_id, target_runtime_id, 'revoked'::text,
                        (SELECT grant_row.revoked_at
                         FROM axiom_private.workspace_grants AS grant_row
                         WHERE grant_row.grant_id = p_grant_id);
    RETURN;
  END IF;

  UPDATE axiom_private.workspace_grants AS grant_row
  SET status = 'revoked', revoked_at = now_value
  WHERE grant_row.grant_id = p_grant_id;

  UPDATE axiom_private.deliveries AS delivery
  SET status = 'cancelled',
      lease_token_sha256 = NULL,
      lease_expires_at = NULL,
      claimed_at = NULL,
      fencing_generation = fencing_generation + 1,
      completed_at = now_value
  WHERE delivery.grant_id = p_grant_id
    AND delivery.status IN ('pending', 'leased');

  UPDATE axiom_private.messages AS message
  SET status = 'cancelled', updated_at = now_value
  WHERE message.grant_id = p_grant_id
    AND message.status IN ('pending', 'claimed');

  INSERT INTO axiom_private.operator_audit_events (
    tenant_id, workspace_id, actor_subject, runtime_id, grant_id, event_type, details, created_at
  ) VALUES (
    p_tenant_id, p_workspace_id, actor_subject, target_runtime_id, p_grant_id,
    'workspace_grant.revoked', '{}'::jsonb, now_value
  );

  RETURN QUERY SELECT p_grant_id, target_runtime_id, 'revoked'::text, now_value;
END;
$operator_revoke_workspace_grant$;


CREATE OR REPLACE FUNCTION axiom_private.operator_pause_runtime(
  p_tenant_id uuid,
  p_workspace_id uuid,
  p_runtime_id uuid
)
RETURNS TABLE (runtime_id uuid, status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, pg_temp
AS $operator_pause_runtime$
DECLARE
  actor_subject text;
  runtime_status text;
  now_value timestamptz := clock_timestamp();
  cancelled_messages integer := 0;
  cancelled_deliveries integer := 0;
  revoked_grants integer := 0;
BEGIN
  actor_subject := app_private.verified_axiom_operator_subject(p_tenant_id, p_workspace_id);
  IF actor_subject IS NULL OR NOT EXISTS (
    SELECT 1 FROM axiom_private.pairing_challenges AS original_pairing
    WHERE original_pairing.runtime_id = p_runtime_id
      AND original_pairing.tenant_id = p_tenant_id
      AND original_pairing.workspace_id = p_workspace_id
      AND original_pairing.approved_by_subject = actor_subject
      AND original_pairing.status IN ('pending', 'consumed', 'expired')
  ) THEN
    RAISE EXCEPTION 'Only the original pairing operator can pause this Axiom runtime'
      USING ERRCODE = '42501';
  END IF;

  SELECT rr.status INTO runtime_status
  FROM axiom_private.runtime_registry AS rr
  WHERE rr.runtime_id = p_runtime_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Axiom runtime was not found' USING ERRCODE = 'P0002'; END IF;
  IF runtime_status = 'revoked' THEN
    RAISE EXCEPTION 'A revoked Axiom runtime cannot be paused' USING ERRCODE = '55000';
  END IF;
  IF runtime_status = 'paused' THEN
    RETURN QUERY SELECT p_runtime_id, 'paused'::text;
    RETURN;
  END IF;
  IF runtime_status <> 'active' THEN
    RAISE EXCEPTION 'Only an active Axiom runtime can be paused' USING ERRCODE = '55000';
  END IF;

  IF EXISTS (
    SELECT 1 FROM axiom_private.workspace_grants AS other_grant
    WHERE other_grant.runtime_id = p_runtime_id
      AND other_grant.status = 'active'
      AND other_grant.expires_at > now_value
      AND (other_grant.tenant_id <> p_tenant_id OR other_grant.workspace_id <> p_workspace_id)
  ) OR EXISTS (
    SELECT 1 FROM axiom_private.pairing_challenges AS other_challenge
    WHERE other_challenge.runtime_id = p_runtime_id
      AND other_challenge.status = 'pending'
      AND other_challenge.expires_at > now_value
      AND (other_challenge.tenant_id <> p_tenant_id OR other_challenge.workspace_id <> p_workspace_id)
  ) THEN
    RAISE EXCEPTION 'Axiom runtime has active grants or pairing challenges in another workspace; those workspace operators must revoke them first'
      USING ERRCODE = '55000';
  END IF;

  PERFORM 1 FROM axiom_private.runtime_keys
  WHERE runtime_keys.runtime_id = p_runtime_id ORDER BY key_id FOR UPDATE;
  PERFORM 1 FROM axiom_private.pairing_challenges AS challenge
  WHERE challenge.runtime_id = p_runtime_id AND challenge.status = 'pending'
  ORDER BY challenge.challenge_id FOR UPDATE;
  PERFORM 1 FROM axiom_private.workspace_grants
  WHERE workspace_grants.runtime_id = p_runtime_id ORDER BY grant_id FOR UPDATE;
  PERFORM 1 FROM axiom_private.messages AS message
  WHERE (message.sender_runtime_id = p_runtime_id OR message.recipient_runtime_id = p_runtime_id)
    AND message.status IN ('pending', 'claimed')
  ORDER BY message.message_id FOR UPDATE;
  PERFORM 1
  FROM axiom_private.deliveries AS delivery
  JOIN axiom_private.messages AS message ON message.message_id = delivery.message_id
  WHERE (message.sender_runtime_id = p_runtime_id OR message.recipient_runtime_id = p_runtime_id)
    AND message.status IN ('pending', 'claimed')
    AND delivery.status IN ('pending', 'leased')
  ORDER BY delivery.delivery_id
  FOR UPDATE OF delivery;

  UPDATE axiom_private.pairing_challenges AS challenge
  SET status = 'revoked'
  WHERE challenge.runtime_id = p_runtime_id AND challenge.status = 'pending';
  UPDATE axiom_private.runtime_keys AS key_row
  SET status = 'revoked', revoked_at = now_value
  WHERE key_row.runtime_id = p_runtime_id AND key_row.status = 'pending';
  UPDATE axiom_private.workspace_grants AS grant_row
  SET status = 'revoked', revoked_at = now_value
  WHERE grant_row.runtime_id = p_runtime_id AND grant_row.status = 'active';
  GET DIAGNOSTICS revoked_grants = ROW_COUNT;

  UPDATE axiom_private.deliveries AS delivery
  SET status = 'cancelled', lease_token_sha256 = NULL,
      lease_expires_at = NULL, claimed_at = NULL,
      fencing_generation = fencing_generation + 1, completed_at = now_value
  WHERE delivery.status IN ('pending', 'leased')
    AND delivery.message_id IN (
      SELECT message.message_id
      FROM axiom_private.messages AS message
      WHERE (message.sender_runtime_id = p_runtime_id OR message.recipient_runtime_id = p_runtime_id)
        AND message.status IN ('pending', 'claimed')
    );
  GET DIAGNOSTICS cancelled_deliveries = ROW_COUNT;

  UPDATE axiom_private.messages AS message
  SET status = 'cancelled', updated_at = now_value
  WHERE (message.sender_runtime_id = p_runtime_id OR message.recipient_runtime_id = p_runtime_id)
    AND message.status IN ('pending', 'claimed');
  GET DIAGNOSTICS cancelled_messages = ROW_COUNT;

  UPDATE axiom_private.runtime_registry AS runtime_row
  SET status = 'paused'
  WHERE runtime_row.runtime_id = p_runtime_id;

  INSERT INTO axiom_private.operator_audit_events(
    tenant_id, workspace_id, actor_subject, runtime_id, event_type, details, created_at
  ) VALUES (
    p_tenant_id, p_workspace_id, actor_subject, p_runtime_id, 'runtime.paused',
    jsonb_build_object(
      'revokedGrants', revoked_grants,
      'cancelledMessages', cancelled_messages,
      'cancelledDeliveries', cancelled_deliveries,
      'requiresGrantReapprovalOnResume', true
    ),
    now_value
  );

  RETURN QUERY SELECT p_runtime_id, 'paused'::text;
END;
$operator_pause_runtime$;

CREATE OR REPLACE FUNCTION axiom_private.operator_revoke_runtime(
  p_tenant_id uuid,
  p_workspace_id uuid,
  p_runtime_id uuid
)
RETURNS TABLE (runtime_id uuid, status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, pg_temp
AS $operator_revoke_runtime$
DECLARE
  actor_subject text;
  runtime_status text;
  now_value timestamptz := clock_timestamp();
  cancelled_messages integer := 0;
  cancelled_deliveries integer := 0;
  revoked_grants integer := 0;
  revoked_keys integer := 0;
BEGIN
  actor_subject := app_private.verified_axiom_operator_subject(p_tenant_id, p_workspace_id);
  IF actor_subject IS NULL OR NOT EXISTS (
    SELECT 1 FROM axiom_private.pairing_challenges AS original_pairing
    WHERE original_pairing.runtime_id = p_runtime_id
      AND original_pairing.tenant_id = p_tenant_id
      AND original_pairing.workspace_id = p_workspace_id
      AND original_pairing.approved_by_subject = actor_subject
      AND original_pairing.status IN ('pending', 'consumed', 'expired')
  ) THEN
    RAISE EXCEPTION 'Only the original pairing operator can revoke this Axiom runtime'
      USING ERRCODE = '42501';
  END IF;

  SELECT rr.status INTO runtime_status
  FROM axiom_private.runtime_registry AS rr
  WHERE rr.runtime_id = p_runtime_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Axiom runtime was not found' USING ERRCODE = 'P0002'; END IF;
  IF runtime_status = 'revoked' THEN
    RETURN QUERY SELECT p_runtime_id, 'revoked'::text;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM axiom_private.workspace_grants AS other_grant
    WHERE other_grant.runtime_id = p_runtime_id
      AND other_grant.status = 'active'
      AND other_grant.expires_at > now_value
      AND (other_grant.tenant_id <> p_tenant_id OR other_grant.workspace_id <> p_workspace_id)
  ) OR EXISTS (
    SELECT 1 FROM axiom_private.pairing_challenges AS other_challenge
    WHERE other_challenge.runtime_id = p_runtime_id
      AND other_challenge.status = 'pending'
      AND other_challenge.expires_at > now_value
      AND (other_challenge.tenant_id <> p_tenant_id OR other_challenge.workspace_id <> p_workspace_id)
  ) THEN
    RAISE EXCEPTION 'Axiom runtime has active grants or pairing challenges in another workspace; those workspace operators must revoke them first'
      USING ERRCODE = '55000';
  END IF;

  PERFORM 1 FROM axiom_private.runtime_keys
  WHERE runtime_keys.runtime_id = p_runtime_id ORDER BY key_id FOR UPDATE;
  PERFORM 1 FROM axiom_private.pairing_challenges AS challenge
  WHERE challenge.runtime_id = p_runtime_id AND challenge.status = 'pending'
  ORDER BY challenge.challenge_id FOR UPDATE;
  PERFORM 1 FROM axiom_private.workspace_grants
  WHERE workspace_grants.runtime_id = p_runtime_id ORDER BY grant_id FOR UPDATE;
  PERFORM 1 FROM axiom_private.messages AS message
  WHERE (message.sender_runtime_id = p_runtime_id OR message.recipient_runtime_id = p_runtime_id)
    AND message.status IN ('pending', 'claimed')
  ORDER BY message.message_id FOR UPDATE;
  PERFORM 1
  FROM axiom_private.deliveries AS delivery
  JOIN axiom_private.messages AS message ON message.message_id = delivery.message_id
  WHERE (message.sender_runtime_id = p_runtime_id OR message.recipient_runtime_id = p_runtime_id)
    AND message.status IN ('pending', 'claimed')
    AND delivery.status IN ('pending', 'leased')
  ORDER BY delivery.delivery_id
  FOR UPDATE OF delivery;

  UPDATE axiom_private.pairing_challenges AS challenge
  SET status = 'revoked'
  WHERE challenge.runtime_id = p_runtime_id AND challenge.status = 'pending';
  UPDATE axiom_private.runtime_keys AS key_row
  SET status = 'revoked', revoked_at = now_value
  WHERE key_row.runtime_id = p_runtime_id AND key_row.status <> 'revoked';
  GET DIAGNOSTICS revoked_keys = ROW_COUNT;
  UPDATE axiom_private.workspace_grants AS grant_row
  SET status = 'revoked', revoked_at = now_value
  WHERE grant_row.runtime_id = p_runtime_id AND grant_row.status = 'active';
  GET DIAGNOSTICS revoked_grants = ROW_COUNT;

  UPDATE axiom_private.deliveries AS delivery
  SET status = 'cancelled', lease_token_sha256 = NULL,
      lease_expires_at = NULL, claimed_at = NULL,
      fencing_generation = fencing_generation + 1, completed_at = now_value
  WHERE delivery.status IN ('pending', 'leased')
    AND delivery.message_id IN (
      SELECT message.message_id
      FROM axiom_private.messages AS message
      WHERE (message.sender_runtime_id = p_runtime_id OR message.recipient_runtime_id = p_runtime_id)
        AND message.status IN ('pending', 'claimed')
    );
  GET DIAGNOSTICS cancelled_deliveries = ROW_COUNT;

  UPDATE axiom_private.messages AS message
  SET status = 'cancelled', updated_at = now_value
  WHERE (message.sender_runtime_id = p_runtime_id OR message.recipient_runtime_id = p_runtime_id)
    AND message.status IN ('pending', 'claimed');
  GET DIAGNOSTICS cancelled_messages = ROW_COUNT;

  UPDATE axiom_private.runtime_registry AS runtime_row
  SET status = 'revoked', revoked_at = now_value
  WHERE runtime_row.runtime_id = p_runtime_id;

  INSERT INTO axiom_private.operator_audit_events(
    tenant_id, workspace_id, actor_subject, runtime_id, event_type, details, created_at
  ) VALUES (
    p_tenant_id, p_workspace_id, actor_subject, p_runtime_id, 'runtime.revoked',
    jsonb_build_object(
      'revokedKeys', revoked_keys,
      'revokedGrants', revoked_grants,
      'cancelledMessages', cancelled_messages,
      'cancelledDeliveries', cancelled_deliveries
    ),
    now_value
  );

  RETURN QUERY SELECT p_runtime_id, 'revoked'::text;
END;
$operator_revoke_runtime$;

RESET ROLE;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0044_axiom_operator_output_column_qualification')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
