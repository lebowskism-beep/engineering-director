-- Explicit runtime pause/resume/revoke and Ed25519 key rotation lifecycle.
BEGIN;

SET ROLE ed_axiom_mailbox_owner;

ALTER TABLE axiom_private.runtime_keys
  ADD COLUMN retired_at timestamptz;
ALTER TABLE axiom_private.runtime_keys
  ADD CONSTRAINT runtime_keys_retired_at_check
  CHECK (status <> 'retired' OR retired_at IS NOT NULL);

CREATE UNIQUE INDEX IF NOT EXISTS runtime_keys_runtime_fingerprint_unique
  ON axiom_private.runtime_keys(runtime_id, fingerprint_sha256);

ALTER TABLE axiom_private.operator_audit_events
  DROP CONSTRAINT operator_audit_events_event_type_check;
CREATE UNIQUE INDEX IF NOT EXISTS runtime_keys_runtime_fingerprint_unique
  ON axiom_private.runtime_keys(runtime_id, fingerprint_sha256);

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
    'runtime.key_retired'
  ));

CREATE OR REPLACE FUNCTION axiom_private.operator_get_pairing_challenge(
  p_tenant_id uuid,
  p_workspace_id uuid,
  p_challenge_id uuid
)
RETURNS TABLE (
  challenge_id uuid,
  runtime_id uuid,
  tenant_id uuid,
  workspace_id uuid,
  approved_by_subject text,
  key_id text,
  challenge_bytes bytea,
  expires_at timestamptz,
  public_key_pem text,
  fingerprint_sha256 text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, pg_temp
AS $operator_get_pairing_challenge$
DECLARE
  actor_subject text;
  target_runtime_id uuid;
  target_key_id text;
  runtime_status text;
  key_status text;
  challenge_actor text;
  challenge_status text;
  challenge_expiry timestamptz;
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
  SELECT rk.status INTO key_status
  FROM axiom_private.runtime_keys AS rk
  WHERE rk.runtime_id = target_runtime_id AND rk.key_id = target_key_id
  FOR UPDATE;
  SELECT pc.approved_by_subject, pc.status, pc.expires_at
  INTO challenge_actor, challenge_status, challenge_expiry
  FROM axiom_private.pairing_challenges AS pc
  WHERE pc.challenge_id = p_challenge_id
    AND pc.tenant_id = p_tenant_id
    AND pc.workspace_id = p_workspace_id
  FOR UPDATE;

  IF challenge_actor IS DISTINCT FROM actor_subject
     OR challenge_status IS DISTINCT FROM 'pending'
     OR challenge_expiry <= clock_timestamp()
     OR runtime_status NOT IN ('pending', 'active')
     OR key_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'Axiom pairing challenge is expired, consumed, or no longer valid'
      USING ERRCODE = '55000';
  END IF;

  RETURN QUERY
  SELECT pc.challenge_id, pc.runtime_id, pc.tenant_id, pc.workspace_id,
         pc.approved_by_subject, pc.key_id, pc.challenge_bytes, pc.expires_at,
         rk.public_key_pem, rk.fingerprint_sha256
  FROM axiom_private.pairing_challenges AS pc
  JOIN axiom_private.runtime_keys AS rk
    ON rk.runtime_id = pc.runtime_id AND rk.key_id = pc.key_id
  WHERE pc.challenge_id = p_challenge_id
    AND pc.tenant_id = p_tenant_id
    AND pc.workspace_id = p_workspace_id
    AND pc.approved_by_subject = actor_subject
    AND pc.status = 'pending'
    AND pc.expires_at > clock_timestamp()
  FOR UPDATE OF pc, rk;
END;
$operator_get_pairing_challenge$;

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

  UPDATE axiom_private.pairing_challenges
  SET status = 'consumed', consumed_at = now_value
  WHERE challenge_id = p_challenge_id;

  UPDATE axiom_private.runtime_keys
  SET status = 'active'
  WHERE runtime_id = target_runtime_id AND key_id = target_key_id;

  IF runtime_status = 'pending' THEN
    UPDATE axiom_private.runtime_registry
    SET status = 'active'
    WHERE runtime_id = target_runtime_id;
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

CREATE FUNCTION axiom_private.operator_create_key_rotation_challenge(
  p_tenant_id uuid,
  p_workspace_id uuid,
  p_runtime_id uuid,
  p_key_id text,
  p_public_key_pem text,
  p_fingerprint_sha256 text,
  p_challenge_bytes bytea
)
RETURNS TABLE (
  challenge_id uuid,
  runtime_id uuid,
  tenant_id uuid,
  workspace_id uuid,
  approved_by_subject text,
  key_id text,
  challenge_bytes bytea,
  expires_at timestamptz,
  public_key_pem text,
  fingerprint_sha256 text,
  replayed boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, pg_temp
AS $operator_create_key_rotation_challenge$
DECLARE
  actor_subject text;
  runtime_status text;
  created_value timestamptz := clock_timestamp();
  challenge_value uuid;
  existing_challenge axiom_private.pairing_challenges%ROWTYPE;
  existing_public_key text;
  existing_fingerprint text;
BEGIN
  actor_subject := app_private.verified_axiom_operator_subject(p_tenant_id, p_workspace_id);
  IF actor_subject IS NULL THEN
    RAISE EXCEPTION 'Workspace owner/admin approval is required' USING ERRCODE = '42501';
  END IF;
  IF p_runtime_id IS NULL
     OR p_key_id IS NULL OR p_key_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_public_key_pem IS NULL OR length(p_public_key_pem) NOT BETWEEN 100 AND 512
     OR p_fingerprint_sha256 IS NULL OR p_fingerprint_sha256 !~ '^[0-9a-f]{64}$'
     OR encode(pg_catalog.sha256(convert_to(p_public_key_pem, 'UTF8')), 'hex') <> p_fingerprint_sha256
     OR p_challenge_bytes IS NULL OR octet_length(p_challenge_bytes) <> 32 THEN
    RAISE EXCEPTION 'Invalid Axiom key rotation request' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM axiom_private.pairing_challenges AS original_pairing
    WHERE original_pairing.runtime_id = p_runtime_id
      AND original_pairing.tenant_id = p_tenant_id
      AND original_pairing.workspace_id = p_workspace_id
      AND original_pairing.approved_by_subject = actor_subject
      AND original_pairing.status IN ('pending', 'consumed', 'expired')
  ) THEN
    RAISE EXCEPTION 'Only the original pairing operator can rotate this runtime key'
      USING ERRCODE = '42501';
  END IF;

  SELECT rr.status INTO runtime_status
  FROM axiom_private.runtime_registry AS rr
  WHERE rr.runtime_id = p_runtime_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Axiom runtime was not found' USING ERRCODE = 'P0002';
  END IF;
  IF runtime_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Only an active Axiom runtime can rotate its key'
      USING ERRCODE = '55000';
  END IF;

  PERFORM 1
  FROM axiom_private.runtime_keys AS rk
  WHERE rk.runtime_id = p_runtime_id
  ORDER BY rk.key_id
  FOR UPDATE;
  PERFORM 1
  FROM axiom_private.pairing_challenges AS pc
  WHERE pc.runtime_id = p_runtime_id AND pc.status = 'pending'
  ORDER BY pc.challenge_id
  FOR UPDATE;

  SELECT pc.* INTO existing_challenge
  FROM axiom_private.pairing_challenges AS pc
  JOIN axiom_private.runtime_keys AS rk
    ON rk.runtime_id = pc.runtime_id AND rk.key_id = pc.key_id
  WHERE pc.runtime_id = p_runtime_id
    AND pc.tenant_id = p_tenant_id
    AND pc.workspace_id = p_workspace_id
    AND pc.approved_by_subject = actor_subject
    AND pc.key_id = p_key_id
    AND pc.status = 'pending'
    AND pc.expires_at > created_value
    AND rk.status = 'pending'
  FOR UPDATE OF pc, rk;

  IF FOUND THEN
    SELECT rk.public_key_pem, rk.fingerprint_sha256
    INTO existing_public_key, existing_fingerprint
    FROM axiom_private.runtime_keys AS rk
    WHERE rk.runtime_id = p_runtime_id AND rk.key_id = p_key_id;
    IF existing_public_key IS DISTINCT FROM p_public_key_pem
       OR existing_fingerprint IS DISTINCT FROM p_fingerprint_sha256 THEN
      RAISE EXCEPTION 'Axiom key ID was reused with different public key material'
        USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT existing_challenge.challenge_id, existing_challenge.runtime_id,
      existing_challenge.tenant_id, existing_challenge.workspace_id,
      existing_challenge.approved_by_subject, existing_challenge.key_id,
      existing_challenge.challenge_bytes, existing_challenge.expires_at,
      existing_public_key, existing_fingerprint, true;
    RETURN;
  END IF;

  UPDATE axiom_private.pairing_challenges AS pc
  SET status = 'expired'
  WHERE pc.runtime_id = p_runtime_id
    AND pc.status = 'pending'
    AND pc.expires_at <= created_value;
  UPDATE axiom_private.runtime_keys AS rk
  SET status = 'revoked', revoked_at = created_value
  WHERE rk.runtime_id = p_runtime_id
    AND rk.status = 'pending'
    AND NOT EXISTS (
      SELECT 1 FROM axiom_private.pairing_challenges AS pc
      WHERE pc.runtime_id = rk.runtime_id AND pc.key_id = rk.key_id AND pc.status = 'pending'
    );

  IF EXISTS (
    SELECT 1 FROM axiom_private.pairing_challenges AS pc
    WHERE pc.runtime_id = p_runtime_id
      AND pc.status = 'pending'
      AND pc.expires_at > created_value
  ) THEN
    RAISE EXCEPTION 'Another unexpired key rotation challenge is already pending'
      USING ERRCODE = '55000';
  END IF;

  IF EXISTS (
    SELECT 1 FROM axiom_private.runtime_keys AS rk
    WHERE rk.runtime_id = p_runtime_id AND rk.key_id = p_key_id
  ) THEN
    RAISE EXCEPTION 'Axiom key ID has already been used for this runtime'
      USING ERRCODE = '23505';
  END IF;

  challenge_value := gen_random_uuid();
  INSERT INTO axiom_private.runtime_keys(
    runtime_id, key_id, public_key_pem, fingerprint_sha256, status, created_at
  ) VALUES (
    p_runtime_id, p_key_id, p_public_key_pem, p_fingerprint_sha256, 'pending', created_value
  );

  INSERT INTO axiom_private.pairing_challenges(
    challenge_id, runtime_id, tenant_id, workspace_id, approved_by_subject,
    key_id, challenge_bytes, status, created_at, expires_at
  ) VALUES (
    challenge_value, p_runtime_id, p_tenant_id, p_workspace_id, actor_subject,
    p_key_id, p_challenge_bytes, 'pending', created_value, created_value + interval '5 minutes'
  );

  INSERT INTO axiom_private.operator_audit_events(
    tenant_id, workspace_id, actor_subject, runtime_id, event_type, details, created_at
  ) VALUES (
    p_tenant_id, p_workspace_id, actor_subject, p_runtime_id,
    'runtime.key_rotation_challenge_created',
    jsonb_build_object('keyId', p_key_id, 'fingerprintSha256', p_fingerprint_sha256),
    created_value
  );

  RETURN QUERY SELECT challenge_value, p_runtime_id, p_tenant_id, p_workspace_id,
    actor_subject, p_key_id, p_challenge_bytes, created_value + interval '5 minutes',
    p_public_key_pem, p_fingerprint_sha256, false;
END;
$operator_create_key_rotation_challenge$;

CREATE FUNCTION axiom_private.operator_retire_runtime_key(
  p_tenant_id uuid,
  p_workspace_id uuid,
  p_runtime_id uuid,
  p_key_id text
)
RETURNS TABLE (runtime_id uuid, key_id text, status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, pg_temp
AS $operator_retire_runtime_key$
DECLARE
  actor_subject text;
  runtime_status text;
  active_key_count integer;
BEGIN
  actor_subject := app_private.verified_axiom_operator_subject(p_tenant_id, p_workspace_id);
  IF actor_subject IS NULL OR NOT EXISTS (
    SELECT 1 FROM axiom_private.pairing_challenges AS original_pairing
    WHERE original_pairing.runtime_id = p_runtime_id
      AND original_pairing.tenant_id = p_tenant_id
      AND original_pairing.workspace_id = p_workspace_id
      AND original_pairing.approved_by_subject = actor_subject
      AND original_pairing.status = 'consumed'
  ) THEN
    RAISE EXCEPTION 'Only the original pairing operator can retire this runtime key'
      USING ERRCODE = '42501';
  END IF;

  SELECT rr.status INTO runtime_status
  FROM axiom_private.runtime_registry AS rr
  WHERE rr.runtime_id = p_runtime_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Axiom runtime was not found' USING ERRCODE = 'P0002'; END IF;
  IF runtime_status NOT IN ('active', 'paused') THEN
    RAISE EXCEPTION 'Axiom runtime state does not permit key retirement' USING ERRCODE = '55000';
  END IF;

  PERFORM 1 FROM axiom_private.runtime_keys AS rk
  WHERE rk.runtime_id = p_runtime_id ORDER BY rk.key_id FOR UPDATE;

  SELECT count(*) INTO active_key_count
  FROM axiom_private.runtime_keys AS rk
  WHERE rk.runtime_id = p_runtime_id AND rk.status = 'active';
  IF active_key_count <= 1 THEN
    RAISE EXCEPTION 'The last active Axiom runtime key cannot be retired'
      USING ERRCODE = '55000';
  END IF;

  UPDATE axiom_private.runtime_keys AS rk
  SET status = 'retired', retired_at = clock_timestamp()
  WHERE rk.runtime_id = p_runtime_id AND rk.key_id = p_key_id AND rk.status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The requested active Axiom runtime key was not found'
      USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO axiom_private.operator_audit_events(
    tenant_id, workspace_id, actor_subject, runtime_id, event_type, details
  ) VALUES (
    p_tenant_id, p_workspace_id, actor_subject, p_runtime_id,
    'runtime.key_retired', jsonb_build_object('keyId', p_key_id)
  );

  RETURN QUERY SELECT p_runtime_id, p_key_id, 'retired'::text;
END;
$operator_retire_runtime_key$;

CREATE FUNCTION axiom_private.operator_list_runtime_keys(
  p_tenant_id uuid,
  p_workspace_id uuid,
  p_runtime_id uuid
)
RETURNS TABLE (
  key_id text,
  fingerprint_sha256 text,
  status text,
  created_at timestamptz,
  retired_at timestamptz,
  revoked_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, pg_temp
AS $operator_list_runtime_keys$
DECLARE
  actor_subject text;
BEGIN
  actor_subject := app_private.verified_axiom_operator_subject(p_tenant_id, p_workspace_id);
  IF actor_subject IS NULL OR NOT EXISTS (
    SELECT 1 FROM axiom_private.pairing_challenges AS challenge
    WHERE challenge.runtime_id = p_runtime_id
      AND challenge.tenant_id = p_tenant_id
      AND challenge.workspace_id = p_workspace_id
      AND challenge.status = 'consumed'
  ) THEN
    RAISE EXCEPTION 'Workspace owner/admin access to this Axiom runtime is required'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT rk.key_id, rk.fingerprint_sha256, rk.status, rk.created_at, rk.retired_at, rk.revoked_at
  FROM axiom_private.runtime_keys AS rk
  WHERE rk.runtime_id = p_runtime_id
  ORDER BY rk.created_at, rk.key_id;
END;
$operator_list_runtime_keys$;

CREATE FUNCTION axiom_private.operator_pause_runtime(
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
      AND original_pairing.status = 'consumed'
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

  PERFORM 1 FROM axiom_private.runtime_keys
  WHERE runtime_keys.runtime_id = p_runtime_id ORDER BY key_id FOR UPDATE;
  PERFORM 1 FROM axiom_private.pairing_challenges
  WHERE pairing_challenges.runtime_id = p_runtime_id AND status = 'pending'
  ORDER BY challenge_id FOR UPDATE;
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

  UPDATE axiom_private.pairing_challenges
  SET status = 'revoked'
  WHERE runtime_id = p_runtime_id AND status = 'pending';
  UPDATE axiom_private.runtime_keys
  SET status = 'revoked', revoked_at = now_value
  WHERE runtime_id = p_runtime_id AND status = 'pending';
  UPDATE axiom_private.workspace_grants
  SET status = 'revoked', revoked_at = now_value
  WHERE runtime_id = p_runtime_id AND status = 'active';
  GET DIAGNOSTICS revoked_grants = ROW_COUNT;

  UPDATE axiom_private.deliveries AS delivery
  SET status = 'cancelled', lease_token_sha256 = NULL,
      lease_expires_at = NULL, claimed_at = NULL,
      fencing_generation = fencing_generation + 1,
      completed_at = now_value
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

  UPDATE axiom_private.runtime_registry
  SET status = 'paused'
  WHERE runtime_registry.runtime_id = p_runtime_id;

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

CREATE FUNCTION axiom_private.operator_resume_runtime(
  p_tenant_id uuid,
  p_workspace_id uuid,
  p_runtime_id uuid
)
RETURNS TABLE (runtime_id uuid, status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, pg_temp
AS $operator_resume_runtime$
DECLARE
  actor_subject text;
  runtime_status text;
  now_value timestamptz := clock_timestamp();
BEGIN
  actor_subject := app_private.verified_axiom_operator_subject(p_tenant_id, p_workspace_id);
  IF actor_subject IS NULL OR NOT EXISTS (
    SELECT 1 FROM axiom_private.pairing_challenges AS original_pairing
    WHERE original_pairing.runtime_id = p_runtime_id
      AND original_pairing.tenant_id = p_tenant_id
      AND original_pairing.workspace_id = p_workspace_id
      AND original_pairing.approved_by_subject = actor_subject
      AND original_pairing.status = 'consumed'
  ) THEN
    RAISE EXCEPTION 'Only the original pairing operator can resume this Axiom runtime'
      USING ERRCODE = '42501';
  END IF;

  SELECT rr.status INTO runtime_status
  FROM axiom_private.runtime_registry AS rr
  WHERE rr.runtime_id = p_runtime_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Axiom runtime was not found' USING ERRCODE = 'P0002'; END IF;
  IF runtime_status = 'revoked' THEN
    RAISE EXCEPTION 'A revoked Axiom runtime cannot be resumed' USING ERRCODE = '55000';
  END IF;
  IF runtime_status = 'active' THEN
    RETURN QUERY SELECT p_runtime_id, 'active'::text;
    RETURN;
  END IF;
  IF runtime_status <> 'paused' THEN
    RAISE EXCEPTION 'Only a paused Axiom runtime can be resumed' USING ERRCODE = '55000';
  END IF;

  UPDATE axiom_private.runtime_registry
  SET status = 'active'
  WHERE runtime_registry.runtime_id = p_runtime_id;

  INSERT INTO axiom_private.operator_audit_events(
    tenant_id, workspace_id, actor_subject, runtime_id, event_type, details, created_at
  ) VALUES (
    p_tenant_id, p_workspace_id, actor_subject, p_runtime_id, 'runtime.resumed',
    jsonb_build_object('workspaceGrantsRequireReapproval', true),
    now_value
  );

  RETURN QUERY SELECT p_runtime_id, 'active'::text;
END;
$operator_resume_runtime$;

CREATE FUNCTION axiom_private.operator_revoke_runtime(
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
      AND original_pairing.status = 'consumed'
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

  PERFORM 1 FROM axiom_private.runtime_keys
  WHERE runtime_keys.runtime_id = p_runtime_id ORDER BY key_id FOR UPDATE;
  PERFORM 1 FROM axiom_private.pairing_challenges
  WHERE pairing_challenges.runtime_id = p_runtime_id AND status = 'pending'
  ORDER BY challenge_id FOR UPDATE;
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

  UPDATE axiom_private.pairing_challenges
  SET status = 'revoked'
  WHERE runtime_id = p_runtime_id AND status = 'pending';
  UPDATE axiom_private.runtime_keys
  SET status = 'revoked', revoked_at = now_value
  WHERE runtime_id = p_runtime_id AND status <> 'revoked';
  GET DIAGNOSTICS revoked_keys = ROW_COUNT;
  UPDATE axiom_private.workspace_grants
  SET status = 'revoked', revoked_at = now_value
  WHERE runtime_id = p_runtime_id AND status = 'active';
  GET DIAGNOSTICS revoked_grants = ROW_COUNT;

  UPDATE axiom_private.deliveries AS delivery
  SET status = 'cancelled', lease_token_sha256 = NULL,
      lease_expires_at = NULL, claimed_at = NULL,
      fencing_generation = fencing_generation + 1,
      completed_at = now_value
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

  UPDATE axiom_private.runtime_registry
  SET status = 'revoked', revoked_at = now_value
  WHERE runtime_registry.runtime_id = p_runtime_id;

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

REVOKE ALL ON FUNCTION axiom_private.operator_create_key_rotation_challenge(uuid,uuid,uuid,text,text,text,bytea)
  FROM PUBLIC, ed_axiom_runtime, ed_axiom_login, ed_nova_mailbox_runtime, ed_nova_mailbox_login;
REVOKE ALL ON FUNCTION axiom_private.operator_retire_runtime_key(uuid,uuid,uuid,text)
  FROM PUBLIC, ed_axiom_runtime, ed_axiom_login, ed_nova_mailbox_runtime, ed_nova_mailbox_login;
REVOKE ALL ON FUNCTION axiom_private.operator_list_runtime_keys(uuid,uuid,uuid)
  FROM PUBLIC, ed_axiom_runtime, ed_axiom_login, ed_nova_mailbox_runtime, ed_nova_mailbox_login;
REVOKE ALL ON FUNCTION axiom_private.operator_pause_runtime(uuid,uuid,uuid)
  FROM PUBLIC, ed_axiom_runtime, ed_axiom_login, ed_nova_mailbox_runtime, ed_nova_mailbox_login;
REVOKE ALL ON FUNCTION axiom_private.operator_resume_runtime(uuid,uuid,uuid)
  FROM PUBLIC, ed_axiom_runtime, ed_axiom_login, ed_nova_mailbox_runtime, ed_nova_mailbox_login;
REVOKE ALL ON FUNCTION axiom_private.operator_revoke_runtime(uuid,uuid,uuid)
  FROM PUBLIC, ed_axiom_runtime, ed_axiom_login, ed_nova_mailbox_runtime, ed_nova_mailbox_login;

GRANT EXECUTE ON FUNCTION axiom_private.operator_create_key_rotation_challenge(uuid,uuid,uuid,text,text,text,bytea) TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.operator_retire_runtime_key(uuid,uuid,uuid,text) TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.operator_list_runtime_keys(uuid,uuid,uuid) TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.operator_pause_runtime(uuid,uuid,uuid) TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.operator_resume_runtime(uuid,uuid,uuid) TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.operator_revoke_runtime(uuid,uuid,uuid) TO ed_runtime;

RESET ROLE;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0042_axiom_runtime_lifecycle_and_key_rotation')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
