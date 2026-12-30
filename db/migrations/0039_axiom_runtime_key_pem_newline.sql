-- Accept canonical Node.js SPKI PEM output, which ends in one newline.
-- Existing runtime pairing exports include that terminal newline.
BEGIN;

SET ROLE ed_axiom_mailbox_owner;
ALTER TABLE axiom_private.runtime_keys
  DROP CONSTRAINT runtime_keys_public_key_pem_check;
ALTER TABLE axiom_private.runtime_keys
  ADD CONSTRAINT runtime_keys_public_key_pem_check CHECK (
    length(public_key_pem) BETWEEN 100 AND 512
    AND public_key_pem LIKE '-----BEGIN PUBLIC KEY-----%'
    AND rtrim(public_key_pem, E'\r\n') LIKE '%-----END PUBLIC KEY-----'
  );
RESET ROLE;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0039_axiom_runtime_key_pem_newline')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
