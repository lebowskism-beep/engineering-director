-- Minimal public-key lookup for the Axiom HTTP authenticator.
-- ed_axiom_login receives no direct table privileges; this function returns
-- only the public key and active-state flags for the requested runtime/key.
BEGIN;

GRANT ed_axiom_mailbox_owner TO CURRENT_USER;
SET ROLE ed_axiom_mailbox_owner;

CREATE FUNCTION axiom_private.lookup_runtime_key(
  p_runtime_id uuid,
  p_key_id text
)
RETURNS TABLE (
  runtime_status text,
  key_status text,
  public_key_pem text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private
AS $lookup_runtime_key$
  SELECT runtime.status, key.status, key.public_key_pem
  FROM axiom_private.runtime_registry AS runtime
  INNER JOIN axiom_private.runtime_keys AS key
    ON key.runtime_id = runtime.runtime_id
  WHERE runtime.runtime_id = p_runtime_id
    AND key.key_id = p_key_id
  LIMIT 1
$lookup_runtime_key$;

REVOKE ALL ON FUNCTION axiom_private.lookup_runtime_key(uuid, text)
  FROM PUBLIC, ed_axiom_login;
GRANT EXECUTE ON FUNCTION axiom_private.lookup_runtime_key(uuid, text)
  TO ed_axiom_runtime;

RESET ROLE;
REVOKE ed_axiom_mailbox_owner FROM CURRENT_USER;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0034_axiom_runtime_key_lookup')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
