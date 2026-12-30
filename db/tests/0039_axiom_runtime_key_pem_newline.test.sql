-- Prove canonical Node.js Ed25519 SPKI PEM with a terminal newline is accepted.
BEGIN;

SET ROLE ed_axiom_mailbox_owner;
DO $assert_canonical_pem$
DECLARE
  runtime_value uuid := '33000000-0000-4000-8000-000000000039';
  accepted boolean := false;
BEGIN
  INSERT INTO axiom_private.runtime_registry(runtime_id, display_label, status)
  VALUES (runtime_value, 'axiom-pem-newline-test', 'active');

  INSERT INTO axiom_private.runtime_keys(
    runtime_id, key_id, public_key_pem, fingerprint_sha256, status
  ) VALUES (
    runtime_value,
    'pem-newline-key',
    E'-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA' || repeat('A', 32) ||
      E'\n-----END PUBLIC KEY-----\n',
    repeat('a', 64),
    'active'
  );

  BEGIN
    INSERT INTO axiom_private.runtime_keys(
      runtime_id, key_id, public_key_pem, fingerprint_sha256, status
    ) VALUES (
      runtime_value,
      'pem-invalid-suffix',
      '-----BEGIN PUBLIC KEY-----' || repeat('A', 64) || '-----END PUBLIC KEY-----x',
      repeat('b', 64),
      'active'
    );
  EXCEPTION WHEN check_violation THEN
    accepted := true;
  END;
  IF NOT accepted THEN
    RAISE EXCEPTION 'Axiom runtime key PEM accepted trailing non-whitespace data';
  END IF;
END;
$assert_canonical_pem$;
RESET ROLE;
ROLLBACK;
