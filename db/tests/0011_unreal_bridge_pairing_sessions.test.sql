-- Verify pairing sessions are tenant-bound, expiring, bounded, and single-use.
BEGIN;

INSERT INTO app.tenants (id, name)
VALUES ('91000000-0000-4000-8000-000000000011', 'Unreal pairing test');
INSERT INTO app.tenant_memberships (tenant_id, user_subject, role)
VALUES ('91000000-0000-4000-8000-000000000011', 'unreal-pairing-test-user', 'owner');

INSERT INTO app.unreal_bridge_pairing_sessions (
  id, tenant_id, user_subject, secret_hash, challenge, device_name, expires_at
) VALUES (
  '92000000-0000-4000-8000-000000000011',
  '91000000-0000-4000-8000-000000000011',
  'unreal-pairing-test-user',
  decode(repeat('ab', 32), 'hex'),
  'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG',
  'Test desktop companion',
  now() + interval '5 minutes'
);

DO $pairing_constraints$
DECLARE
  v_count integer;
BEGIN
  SELECT count(*) INTO v_count
  FROM app.unreal_bridge_pairing_sessions
  WHERE id = '92000000-0000-4000-8000-000000000011'
    AND status = 'pending'
    AND failed_attempts = 0
    AND octet_length(secret_hash) = 32;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'valid pairing session was not persisted';
  END IF;

  BEGIN
    INSERT INTO app.unreal_bridge_pairing_sessions (
      id, tenant_id, user_subject, secret_hash, challenge, device_name, expires_at
    ) VALUES (
      '93000000-0000-4000-8000-000000000011',
      '91000000-0000-4000-8000-000000000011',
      'unreal-pairing-test-user',
      decode(repeat('ab', 31), 'hex'),
      'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG',
      'Bad hash',
      now() + interval '5 minutes'
    );
    RAISE EXCEPTION 'short pairing secret hash was accepted';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    UPDATE app.unreal_bridge_pairing_sessions
    SET failed_attempts = 5
    WHERE id = '92000000-0000-4000-8000-000000000011';
    RAISE EXCEPTION 'pending session accepted maximum failed attempts';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  WITH consumed AS (
    UPDATE app.unreal_bridge_pairing_sessions
    SET status = 'consumed', consumed_at = now()
    WHERE id = '92000000-0000-4000-8000-000000000011'
      AND status = 'pending'
      AND expires_at > now()
      AND failed_attempts < 5
    RETURNING tenant_id, user_subject, device_name
  )
  INSERT INTO app.unreal_bridge_devices (
    id, tenant_id, user_subject, display_name, public_key_pem
  )
  SELECT
    '93000000-0000-4000-8000-000000000011',
    consumed.tenant_id,
    consumed.user_subject,
    consumed.device_name,
    '-----BEGIN PUBLIC KEY----- test-ed25519-public-key-material-abcdefghijklmnopqrstuvwxyz0123456789 -----END PUBLIC KEY-----'
  FROM consumed;

  SELECT count(*) INTO v_count
  FROM app.unreal_bridge_pairing_sessions
  WHERE id = '92000000-0000-4000-8000-000000000011'
    AND status = 'consumed'
    AND consumed_at IS NOT NULL;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'consumed pairing session state was not persisted';
  END IF;

  SELECT count(*) INTO v_count
  FROM app.unreal_bridge_devices
  WHERE id = '93000000-0000-4000-8000-000000000011'
    AND tenant_id = '91000000-0000-4000-8000-000000000011'
    AND user_subject = 'unreal-pairing-test-user';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'consumed pairing session did not atomically register its device';
  END IF;

  SELECT count(*) INTO v_count
  FROM app.unreal_bridge_devices
  WHERE id = '93000000-0000-4000-8000-000000000011'
    AND display_name = 'Test desktop companion';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'pairing device display name was not preserved';
  END IF;

  WITH consumed AS (
    UPDATE app.unreal_bridge_pairing_sessions
    SET status = 'consumed', consumed_at = now()
    WHERE id = '92000000-0000-4000-8000-000000000011'
      AND status = 'pending'
      AND expires_at > now()
      AND failed_attempts < 5
    RETURNING tenant_id, user_subject, device_name
  )
  INSERT INTO app.unreal_bridge_devices (
    id, tenant_id, user_subject, display_name, public_key_pem
  )
  SELECT
    '94000000-0000-4000-8000-000000000011',
    consumed.tenant_id,
    consumed.user_subject,
    consumed.device_name,
    '-----BEGIN PUBLIC KEY----- test-ed25519-public-key-material-abcdefghijklmnopqrstuvwxyz0123456789 -----END PUBLIC KEY-----'
  FROM consumed;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'already consumed pairing session was claimed twice';
  END IF;
END $pairing_constraints$;

ROLLBACK;
