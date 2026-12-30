-- Add bounded, replay-safe renewal for Axiom inbox delivery leases.
BEGIN;

GRANT ed_axiom_mailbox_owner TO CURRENT_USER;
SET ROLE ed_axiom_mailbox_owner;

ALTER TABLE axiom_private.request_nonces
  DROP CONSTRAINT request_nonces_route_check;
ALTER TABLE axiom_private.request_nonces
  ADD CONSTRAINT request_nonces_route_check CHECK (
    route IN (
      '/api/axiom/v1/send',
      '/api/axiom/v1/poll',
      '/api/axiom/v1/ack',
      '/api/axiom/v1/renew',
      '/api/axiom/v1/status'
    )
  );

CREATE FUNCTION axiom_private.renew_for_axiom(
  p_runtime_id uuid,
  p_key_id text,
  p_request_id uuid,
  p_nonce text,
  p_body_sha256 text,
  p_grant_id uuid,
  p_delivery_id uuid,
  p_lease_token text,
  p_fencing_generation bigint,
  p_lease_seconds integer
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private
AS $renew_for_axiom$
DECLARE
  runtime_state text;
  key_state text;
  grant_row axiom_private.workspace_grants%ROWTYPE;
  message_row axiom_private.messages%ROWTYPE;
  delivery_row axiom_private.deliveries%ROWTYPE;
  nonce_row axiom_private.request_nonces%ROWTYPE;
  inserted_nonce boolean := false;
  next_expiry timestamptz;
BEGIN
  IF p_runtime_id IS NULL
     OR p_key_id IS NULL OR length(p_key_id) NOT BETWEEN 1 AND 128
     OR p_request_id IS NULL
     OR p_nonce IS NULL OR p_nonce !~ '^[A-Za-z0-9_-]{22,128}$'
     OR p_body_sha256 IS NULL OR p_body_sha256 !~ '^[0-9a-f]{64}$'
     OR p_grant_id IS NULL OR p_delivery_id IS NULL
     OR p_lease_token IS NULL OR length(p_lease_token) <> 72
     OR p_fencing_generation IS NULL OR p_fencing_generation < 1
     OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 10 AND 300 THEN
    RAISE EXCEPTION 'Axiom lease renewal request is invalid' USING ERRCODE = '22023';
  END IF;

  SELECT runtime.status INTO runtime_state
  FROM axiom_private.runtime_registry AS runtime
  WHERE runtime.runtime_id = p_runtime_id
  FOR SHARE;
  IF NOT FOUND OR runtime_state <> 'active' THEN
    RAISE EXCEPTION 'Axiom runtime is not active' USING ERRCODE = '42501';
  END IF;

  SELECT runtime_key.status INTO key_state
  FROM axiom_private.runtime_keys AS runtime_key
  WHERE runtime_key.runtime_id = p_runtime_id AND runtime_key.key_id = p_key_id
  FOR SHARE;
  IF NOT FOUND OR key_state <> 'active' THEN
    RAISE EXCEPTION 'Axiom runtime key is not active' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO grant_row
  FROM axiom_private.workspace_grants AS workspace_grant
  WHERE workspace_grant.grant_id = p_grant_id
    AND workspace_grant.runtime_id = p_runtime_id
  FOR SHARE;
  IF NOT FOUND
     OR grant_row.status <> 'active'
     OR grant_row.expires_at <= clock_timestamp()
     OR NOT ('message.receive' = ANY(grant_row.capabilities)) THEN
    RAISE EXCEPTION 'Axiom message-receive grant is not active' USING ERRCODE = '42501';
  END IF;

  INSERT INTO axiom_private.request_nonces(
    runtime_id, key_id, request_id, nonce, route, body_sha256, expires_at
  ) VALUES (
    p_runtime_id, p_key_id, p_request_id, p_nonce,
    '/api/axiom/v1/renew', p_body_sha256, clock_timestamp() + interval '10 minutes'
  )
  ON CONFLICT DO NOTHING
  RETURNING true INTO inserted_nonce;

  IF NOT COALESCE(inserted_nonce, false) THEN
    SELECT * INTO nonce_row
    FROM axiom_private.request_nonces AS nonce
    WHERE nonce.runtime_id = p_runtime_id
      AND (nonce.nonce = p_nonce OR nonce.request_id = p_request_id)
    FOR UPDATE;
    IF NOT FOUND
       OR nonce_row.key_id <> p_key_id
       OR nonce_row.request_id <> p_request_id
       OR nonce_row.nonce <> p_nonce
       OR nonce_row.route <> '/api/axiom/v1/renew'
       OR nonce_row.body_sha256 <> p_body_sha256
       OR nonce_row.expires_at <= clock_timestamp()
       OR nonce_row.message_id IS NULL THEN
      RAISE EXCEPTION 'Axiom renewal replay or identifier collision' USING ERRCODE = '23505';
    END IF;

    SELECT delivery.lease_expires_at INTO next_expiry
    FROM axiom_private.deliveries AS delivery
    WHERE delivery.delivery_id = p_delivery_id
      AND delivery.message_id = nonce_row.message_id
      AND delivery.status = 'leased'
      AND delivery.fencing_generation = p_fencing_generation
      AND delivery.lease_token_sha256 = encode(
        pg_catalog.sha256(convert_to(p_lease_token, 'UTF8')), 'hex'
      )
      AND delivery.lease_expires_at > clock_timestamp();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Axiom renewal replay no longer has a live lease' USING ERRCODE = '55000';
    END IF;
    RETURN next_expiry;
  END IF;

  SELECT * INTO message_row
  FROM axiom_private.messages AS message
  WHERE message.message_id = (
    SELECT delivery.message_id
    FROM axiom_private.deliveries AS delivery
    WHERE delivery.delivery_id = p_delivery_id
      AND delivery.grant_id = p_grant_id
      AND delivery.recipient_kind = 'axiom_runtime'
      AND delivery.recipient_runtime_id = p_runtime_id
  )
    AND message.direction = 'to_axiom'
    AND message.recipient_runtime_id = p_runtime_id
    AND message.grant_id = p_grant_id
  FOR UPDATE;
  IF NOT FOUND OR message_row.status <> 'claimed'
     OR message_row.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Axiom inbox message is no longer claimable' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO delivery_row
  FROM axiom_private.deliveries AS delivery
  WHERE delivery.delivery_id = p_delivery_id
    AND delivery.message_id = message_row.message_id
    AND delivery.grant_id = p_grant_id
    AND delivery.recipient_kind = 'axiom_runtime'
    AND delivery.recipient_runtime_id = p_runtime_id
  FOR UPDATE;
  IF NOT FOUND
     OR delivery_row.status <> 'leased'
     OR delivery_row.fencing_generation <> p_fencing_generation
     OR delivery_row.lease_token_sha256 IS DISTINCT FROM encode(
       pg_catalog.sha256(convert_to(p_lease_token, 'UTF8')), 'hex'
     )
     OR delivery_row.lease_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Axiom inbox lease was lost' USING ERRCODE = '55000';
  END IF;

  next_expiry := LEAST(
    clock_timestamp() + make_interval(secs => p_lease_seconds),
    message_row.expires_at
  );
  UPDATE axiom_private.deliveries AS delivery
  SET lease_expires_at = next_expiry
  WHERE delivery.delivery_id = p_delivery_id;

  UPDATE axiom_private.request_nonces
  SET message_id = message_row.message_id
  WHERE runtime_id = p_runtime_id AND nonce = p_nonce;

  RETURN next_expiry;
END;
$renew_for_axiom$;

REVOKE ALL ON FUNCTION axiom_private.renew_for_axiom(uuid,text,uuid,text,text,uuid,uuid,text,bigint,integer)
  FROM PUBLIC, ed_axiom_login, ed_nova_mailbox_runtime, ed_nova_mailbox_login;
GRANT EXECUTE ON FUNCTION axiom_private.renew_for_axiom(uuid,text,uuid,text,text,uuid,uuid,text,bigint,integer)
  TO ed_axiom_runtime;

RESET ROLE;
REVOKE ed_axiom_mailbox_owner FROM CURRENT_USER;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0037_axiom_runtime_lease_renewal')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
