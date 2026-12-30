-- Verify the Axiom login can resolve only a requested runtime public key
-- through the narrow SECURITY DEFINER function and cannot read its tables.
BEGIN;

SET ROLE ed_axiom_mailbox_owner;
INSERT INTO axiom_private.runtime_registry(runtime_id, display_label, status)
VALUES ('33000000-0000-4000-8000-000000000051', 'axiom-key-lookup-test', 'active');
INSERT INTO axiom_private.runtime_keys(
  runtime_id, key_id, public_key_pem, fingerprint_sha256, status
) VALUES (
  '33000000-0000-4000-8000-000000000051', 'lookup-key',
  '-----BEGIN PUBLIC KEY-----' || repeat('A', 64) || '-----END PUBLIC KEY-----',
  repeat('d', 64), 'active'
);
RESET ROLE;

SET ROLE ed_axiom_runtime;
DO $assert_lookup_boundary$
DECLARE
  row_value record;
  direct_read_rejected boolean := false;
BEGIN
  SELECT * INTO row_value
  FROM axiom_private.lookup_runtime_key(
    '33000000-0000-4000-8000-000000000051', 'lookup-key'
  );
  IF row_value.runtime_status <> 'active'
     OR row_value.key_status <> 'active'
     OR row_value.public_key_pem NOT LIKE '-----BEGIN PUBLIC KEY-----%' THEN
    RAISE EXCEPTION 'public key lookup did not return the active key';
  END IF;

  BEGIN
    PERFORM 1 FROM axiom_private.runtime_keys;
  EXCEPTION WHEN insufficient_privilege THEN
    direct_read_rejected := true;
  END;
  IF NOT direct_read_rejected THEN
    RAISE EXCEPTION 'Axiom runtime was granted direct runtime-key table access';
  END IF;
END;
$assert_lookup_boundary$;
RESET ROLE;
ROLLBACK;
