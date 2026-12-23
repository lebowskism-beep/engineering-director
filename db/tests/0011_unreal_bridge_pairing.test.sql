-- Verify challenge ownership, expiry, and atomic single-use pairing.
BEGIN;

INSERT INTO app.tenants (id, name)
VALUES ('91000000-0000-4000-8000-000000000011', 'Unreal pairing test');
INSERT INTO app.tenant_memberships (tenant_id, user_subject, role)
VALUES ('91000000-0000-4000-8000-000000000011', 'unreal-pairing-test-user', 'owner');

INSERT INTO app.unreal_bridge_pairing_challenges (
  id, tenant_id, user_subject, challenge_hash, expires_at
) VALUES (
  '92000000-0000-4000-8000-000000000011',
  '91000000-0000-4000-8000-000000000011',
  'unreal-pairing-test-user',
  repeat('a', 64),
  now() + interval '5 minutes'
);

DO $$
DECLARE
  v_count integer;
BEGIN
  WITH claimed AS (
    UPDATE app.unreal_bridge_pairing_challenges
       SET consumed_at = now()
     WHERE id = '92000000-0000-4000-8000-000000000011'
       AND tenant_id = '91000000-0000-4000-8000-000000000011'
       AND user_subject = 'unreal-pairing-test-user'
       AND challenge_hash = repeat('a', 64)
       AND consumed_at IS NULL
       AND expires_at > now()
     RETURNING id
  )
  SELECT count(*) INTO v_count FROM claimed;
  IF v_count <> 1 THEN RAISE EXCEPTION 'valid pairing challenge was not consumed'; END IF;

  UPDATE app.unreal_bridge_pairing_challenges
     SET consumed_at = now()
   WHERE id = '92000000-0000-4000-8000-000000000011'
     AND consumed_at IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> 0 THEN RAISE EXCEPTION 'pairing challenge was consumed more than once'; END IF;

  BEGIN
    INSERT INTO app.unreal_bridge_pairing_challenges (
      id, tenant_id, user_subject, challenge_hash, expires_at
    ) VALUES (
      '93000000-0000-4000-8000-000000000011',
      '91000000-0000-4000-8000-000000000011',
      'not-a-member',
      repeat('b', 64),
      now() + interval '5 minutes'
    );
    RAISE EXCEPTION 'pairing challenge without tenant membership was accepted';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;
END $$;

ROLLBACK;
