-- Dedicated Nova service identity and fenced mailbox claim/reply operations.
-- Nova receives only bounded deliveries through SECURITY DEFINER functions.
BEGIN;

DO $role_create$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ed_nova_mailbox_runtime') THEN
    CREATE ROLE ed_nova_mailbox_runtime NOLOGIN NOINHERIT
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ed_nova_mailbox_login') THEN
    CREATE ROLE ed_nova_mailbox_login LOGIN INHERIT
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END;
$role_create$;

-- Establish the intended Nova LOGIN -> runtime edge before removing the
-- migration creator's temporary ADMIN OPTION membership.
GRANT ed_nova_mailbox_runtime TO ed_nova_mailbox_login;

-- Remove temporary creator memberships regardless of the role that granted them.
DO $revoke_nova_creator_memberships$
DECLARE
  membership_edge record;
BEGIN
  FOR membership_edge IN
    SELECT DISTINCT granted_role.rolname AS role_name, grantor_role.rolname AS grantor_name
    FROM pg_auth_members AS membership
    JOIN pg_roles AS member_role ON member_role.oid = membership.member
    JOIN pg_roles AS granted_role ON granted_role.oid = membership.roleid
    JOIN pg_roles AS grantor_role ON grantor_role.oid = membership.grantor
    WHERE member_role.rolname = current_user
      AND granted_role.rolname IN ('ed_nova_mailbox_runtime', 'ed_nova_mailbox_login')
  LOOP
    EXECUTE format(
      'REVOKE %I FROM CURRENT_USER GRANTED BY %I',
      membership_edge.role_name,
      membership_edge.grantor_name
    );
  END LOOP;
END;
$revoke_nova_creator_memberships$;

DO $role_preconditions$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('ed_nova_mailbox_runtime', 'ed_nova_mailbox_login')
      AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication)
  ) THEN
    RAISE EXCEPTION 'Nova mailbox roles must not have elevated PostgreSQL attributes';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'ed_nova_mailbox_runtime' AND rolcanlogin
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'ed_nova_mailbox_login' AND rolcanlogin
  ) THEN
    RAISE EXCEPTION 'Nova mailbox runtime must be NOLOGIN and Nova mailbox login must be LOGIN';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members m
    JOIN pg_roles member_role ON member_role.oid = m.member
    JOIN pg_roles granted_role ON granted_role.oid = m.roleid
    WHERE member_role.rolname = 'ed_nova_mailbox_login'
      AND granted_role.rolname <> 'ed_nova_mailbox_runtime'
  ) THEN
    RAISE EXCEPTION 'Nova mailbox login has unexpected PostgreSQL role memberships';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE (rolname = 'ed_nova_mailbox_runtime' AND rolinherit)
       OR (rolname = 'ed_nova_mailbox_login' AND NOT rolinherit)
  ) THEN
    RAISE EXCEPTION 'Nova mailbox runtime must be NOINHERIT and login must be INHERIT';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members m
    JOIN pg_roles member_role ON member_role.oid = m.member
    JOIN pg_roles granted_role ON granted_role.oid = m.roleid
    WHERE member_role.rolname = 'ed_nova_mailbox_runtime'
       OR granted_role.rolname = 'ed_nova_mailbox_login'
       OR (granted_role.rolname = 'ed_nova_mailbox_runtime' AND member_role.rolname <> 'ed_nova_mailbox_login')
       OR (member_role.rolname = 'ed_nova_mailbox_login' AND granted_role.rolname <> 'ed_nova_mailbox_runtime')
  ) THEN
    RAISE EXCEPTION 'Nova mailbox roles have unexpected direct or transitive role memberships';
  END IF;
END;
$role_preconditions$;

GRANT ed_axiom_mailbox_owner TO CURRENT_USER;
SET ROLE ed_axiom_mailbox_owner;
GRANT USAGE ON SCHEMA axiom_private TO ed_nova_mailbox_runtime;

CREATE FUNCTION axiom_private.claim_next_for_nova(p_lease_seconds integer)
RETURNS TABLE (
  delivery_id uuid,
  message_id uuid,
  lease_token text,
  fencing_generation bigint,
  grant_id uuid,
  tenant_id uuid,
  workspace_id uuid,
  correlation_id uuid,
  payload_bytes bytea,
  payload_sha256 text,
  expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private
AS $claim_next_for_nova$
DECLARE
  candidate record;
  runtime_state text;
  grant_row axiom_private.workspace_grants%ROWTYPE;
  message_row record;
  token_value text;
  generation_value bigint;
BEGIN
  IF p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 10 AND 300 THEN
    RAISE EXCEPTION 'Nova lease duration is invalid' USING ERRCODE = '22023';
  END IF;

  -- Lock order is runtime -> grant -> message -> delivery. This matches the
  -- Axiom send path's runtime/grant prefix and makes grant revocation fence
  -- subsequent claims before any project payload is returned.
  FOR candidate IN
    SELECT workspace_grant.runtime_id, workspace_grant.grant_id
    FROM axiom_private.workspace_grants AS workspace_grant
    WHERE workspace_grant.status = 'active'
      AND workspace_grant.expires_at > clock_timestamp()
      AND 'message.send' = ANY(workspace_grant.capabilities)
      AND 'message.receive' = ANY(workspace_grant.capabilities)
      AND EXISTS (
        SELECT 1
        FROM axiom_private.messages AS message
        INNER JOIN axiom_private.deliveries AS delivery
          ON delivery.message_id = message.message_id
        WHERE message.grant_id = workspace_grant.grant_id
          AND message.sender_runtime_id = workspace_grant.runtime_id
          AND message.direction = 'to_nova'
          AND message.expires_at > clock_timestamp()
          AND (
            (delivery.status = 'pending' AND message.status = 'pending')
            OR
            (delivery.status = 'leased'
              AND delivery.lease_expires_at <= clock_timestamp()
              AND message.status = 'claimed')
          )
      )
    ORDER BY workspace_grant.created_at, workspace_grant.grant_id
  LOOP
    SELECT runtime.status INTO runtime_state
    FROM axiom_private.runtime_registry AS runtime
    WHERE runtime.runtime_id = candidate.runtime_id
    FOR SHARE;
    IF NOT FOUND OR runtime_state <> 'active' THEN
      CONTINUE;
    END IF;

    SELECT * INTO grant_row
    FROM axiom_private.workspace_grants AS workspace_grant
    WHERE workspace_grant.grant_id = candidate.grant_id
      AND workspace_grant.runtime_id = candidate.runtime_id
    FOR SHARE;
    IF NOT FOUND
       OR grant_row.status <> 'active'
       OR grant_row.expires_at <= clock_timestamp()
       OR NOT ('message.send' = ANY(grant_row.capabilities))
       OR NOT ('message.receive' = ANY(grant_row.capabilities)) THEN
      CONTINUE;
    END IF;

    SELECT
      message.message_id,
      delivery.delivery_id,
      message.grant_id,
      message.tenant_id,
      message.workspace_id,
      message.correlation_id,
      message.payload_bytes,
      message.payload_sha256,
      message.expires_at
    INTO message_row
    FROM axiom_private.messages AS message
    INNER JOIN axiom_private.deliveries AS delivery
      ON delivery.message_id = message.message_id
    WHERE message.grant_id = candidate.grant_id
      AND message.sender_runtime_id = candidate.runtime_id
      AND message.direction = 'to_nova'
      AND message.expires_at > clock_timestamp()
      AND (
        (delivery.status = 'pending' AND message.status = 'pending')
        OR
        (delivery.status = 'leased'
          AND delivery.lease_expires_at <= clock_timestamp()
          AND message.status = 'claimed')
      )
    ORDER BY message.created_at, message.message_id
    LIMIT 1
    FOR UPDATE OF message, delivery SKIP LOCKED;

    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    token_value := gen_random_uuid()::text || gen_random_uuid()::text;

    UPDATE axiom_private.deliveries AS delivery
    SET status = 'leased',
        lease_token_sha256 = encode(
          pg_catalog.sha256(convert_to(token_value, 'UTF8')), 'hex'
        ),
        fencing_generation = delivery.fencing_generation + 1,
        claimed_at = clock_timestamp(),
        lease_expires_at = LEAST(
          clock_timestamp() + make_interval(secs => p_lease_seconds),
          message_row.expires_at
        ),
        completed_at = NULL
    WHERE delivery.delivery_id = message_row.delivery_id
    RETURNING delivery.fencing_generation INTO generation_value;

    UPDATE axiom_private.messages AS message
    SET status = 'claimed', updated_at = clock_timestamp()
    WHERE message.message_id = message_row.message_id;

    RETURN QUERY SELECT
      message_row.delivery_id,
      message_row.message_id,
      token_value,
      generation_value,
      message_row.grant_id,
      message_row.tenant_id,
      message_row.workspace_id,
      message_row.correlation_id,
      message_row.payload_bytes,
      message_row.payload_sha256,
      message_row.expires_at;
    RETURN;
  END LOOP;
END;
$claim_next_for_nova$;

CREATE FUNCTION axiom_private.renew_nova_lease(
  p_delivery_id uuid,
  p_lease_token text,
  p_fencing_generation bigint,
  p_lease_seconds integer
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private
AS $renew_nova_lease$
DECLARE
  identity_row record;
  runtime_state text;
  grant_row axiom_private.workspace_grants%ROWTYPE;
  message_row axiom_private.messages%ROWTYPE;
  delivery_row axiom_private.deliveries%ROWTYPE;
  next_expiry timestamptz;
BEGIN
  IF p_delivery_id IS NULL
     OR p_lease_token IS NULL OR length(p_lease_token) <> 72
     OR p_fencing_generation IS NULL OR p_fencing_generation < 1
     OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 10 AND 300 THEN
    RAISE EXCEPTION 'Nova lease renewal request is invalid' USING ERRCODE = '22023';
  END IF;

  SELECT message.sender_runtime_id, message.grant_id
  INTO identity_row
  FROM axiom_private.deliveries AS delivery
  INNER JOIN axiom_private.messages AS message
    ON message.message_id = delivery.message_id
  WHERE delivery.delivery_id = p_delivery_id
    AND message.direction = 'to_nova';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Nova delivery does not exist' USING ERRCODE = '55000';
  END IF;

  SELECT runtime.status INTO runtime_state
  FROM axiom_private.runtime_registry AS runtime
  WHERE runtime.runtime_id = identity_row.sender_runtime_id
  FOR SHARE;
  IF NOT FOUND OR runtime_state <> 'active' THEN
    RAISE EXCEPTION 'Axiom runtime is no longer active' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO grant_row
  FROM axiom_private.workspace_grants AS workspace_grant
  WHERE workspace_grant.grant_id = identity_row.grant_id
    AND workspace_grant.runtime_id = identity_row.sender_runtime_id
  FOR SHARE;
  IF NOT FOUND
     OR grant_row.status <> 'active'
     OR grant_row.expires_at <= clock_timestamp()
     OR NOT ('message.send' = ANY(grant_row.capabilities))
     OR NOT ('message.receive' = ANY(grant_row.capabilities)) THEN
    RAISE EXCEPTION 'Axiom workspace grant is no longer active' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO message_row
  FROM axiom_private.messages AS message
  WHERE message.message_id = (
    SELECT delivery.message_id
    FROM axiom_private.deliveries AS delivery
    WHERE delivery.delivery_id = p_delivery_id
  )
  FOR UPDATE;
  IF NOT FOUND OR message_row.status <> 'claimed'
     OR message_row.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Nova delivery message is no longer claimable' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO delivery_row
  FROM axiom_private.deliveries AS delivery
  WHERE delivery.delivery_id = p_delivery_id
  FOR UPDATE;
  IF NOT FOUND
     OR delivery_row.status <> 'leased'
     OR delivery_row.fencing_generation <> p_fencing_generation
     OR delivery_row.lease_token_sha256 IS DISTINCT FROM encode(
       pg_catalog.sha256(convert_to(p_lease_token, 'UTF8')), 'hex'
     )
     OR delivery_row.lease_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Nova delivery lease was lost' USING ERRCODE = '55000';
  END IF;

  next_expiry := LEAST(
    clock_timestamp() + make_interval(secs => p_lease_seconds),
    message_row.expires_at
  );
  UPDATE axiom_private.deliveries AS delivery
  SET lease_expires_at = next_expiry
  WHERE delivery.delivery_id = p_delivery_id;

  RETURN next_expiry;
END;
$renew_nova_lease$;

CREATE FUNCTION axiom_private.complete_nova_delivery(
  p_delivery_id uuid,
  p_lease_token text,
  p_fencing_generation bigint,
  p_payload_bytes bytea,
  p_payload jsonb,
  p_payload_sha256 text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private
AS $complete_nova_delivery$
DECLARE
  identity_row record;
  runtime_state text;
  grant_row axiom_private.workspace_grants%ROWTYPE;
  message_row axiom_private.messages%ROWTYPE;
  delivery_row axiom_private.deliveries%ROWTYPE;
  reply_message_id uuid;
BEGIN
  IF p_delivery_id IS NULL
     OR p_lease_token IS NULL OR length(p_lease_token) <> 72
     OR p_fencing_generation IS NULL OR p_fencing_generation < 1
     OR p_payload_bytes IS NULL OR octet_length(p_payload_bytes) NOT BETWEEN 2 AND 16384
     OR p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object'
     OR p_payload_sha256 IS NULL OR p_payload_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Nova delivery completion request is invalid' USING ERRCODE = '22023';
  END IF;

  IF convert_from(p_payload_bytes, 'UTF8')::jsonb <> p_payload
     OR encode(pg_catalog.sha256(p_payload_bytes), 'hex') <> p_payload_sha256 THEN
    RAISE EXCEPTION 'Nova reply bytes, JSON, and digest disagree' USING ERRCODE = '22023';
  END IF;

  SELECT message.sender_runtime_id, message.grant_id
  INTO identity_row
  FROM axiom_private.deliveries AS delivery
  INNER JOIN axiom_private.messages AS message
    ON message.message_id = delivery.message_id
  WHERE delivery.delivery_id = p_delivery_id
    AND message.direction = 'to_nova';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Nova delivery does not exist' USING ERRCODE = '55000';
  END IF;

  SELECT runtime.status INTO runtime_state
  FROM axiom_private.runtime_registry AS runtime
  WHERE runtime.runtime_id = identity_row.sender_runtime_id
  FOR SHARE;
  IF NOT FOUND OR runtime_state <> 'active' THEN
    RAISE EXCEPTION 'Axiom runtime is no longer active' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO grant_row
  FROM axiom_private.workspace_grants AS workspace_grant
  WHERE workspace_grant.grant_id = identity_row.grant_id
    AND workspace_grant.runtime_id = identity_row.sender_runtime_id
  FOR SHARE;
  IF NOT FOUND
     OR grant_row.status <> 'active'
     OR grant_row.expires_at <= clock_timestamp()
     OR NOT ('message.send' = ANY(grant_row.capabilities))
     OR NOT ('message.receive' = ANY(grant_row.capabilities)) THEN
    RAISE EXCEPTION 'Axiom workspace grant is no longer active' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO message_row
  FROM axiom_private.messages AS message
  WHERE message.message_id = (
    SELECT delivery.message_id
    FROM axiom_private.deliveries AS delivery
    WHERE delivery.delivery_id = p_delivery_id
  )
  FOR UPDATE;
  IF NOT FOUND OR message_row.status <> 'claimed'
     OR message_row.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Nova delivery message is no longer claimable' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO delivery_row
  FROM axiom_private.deliveries AS delivery
  WHERE delivery.delivery_id = p_delivery_id
  FOR UPDATE;
  IF NOT FOUND
     OR delivery_row.status <> 'leased'
     OR delivery_row.fencing_generation <> p_fencing_generation
     OR delivery_row.lease_token_sha256 IS DISTINCT FROM encode(
       pg_catalog.sha256(convert_to(p_lease_token, 'UTF8')), 'hex'
     )
     OR delivery_row.lease_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Nova delivery lease was lost' USING ERRCODE = '55000';
  END IF;

  IF p_payload->>'protocolVersion' IS DISTINCT FROM '1'
     OR p_payload->>'messageType' IS DISTINCT FROM 'self_assessment_response'
     OR p_payload->>'correlationId' IS DISTINCT FROM message_row.correlation_id::text THEN
    RAISE EXCEPTION 'Nova reply protocol fields do not match the assigned message' USING ERRCODE = '22023';
  END IF;

  reply_message_id := gen_random_uuid();
  INSERT INTO axiom_private.messages(
    message_id, grant_id, tenant_id, workspace_id, direction,
    sender_runtime_id, recipient_runtime_id, correlation_id, idempotency_key,
    schema_version, payload_bytes, payload, payload_sha256, expires_at
  ) VALUES (
    reply_message_id, message_row.grant_id, message_row.tenant_id, message_row.workspace_id,
    'to_axiom', NULL, message_row.sender_runtime_id, message_row.correlation_id,
    gen_random_uuid(), 1, p_payload_bytes, p_payload, p_payload_sha256,
    clock_timestamp() + interval '24 hours'
  );

  INSERT INTO axiom_private.deliveries(
    delivery_id, message_id, recipient_kind, recipient_runtime_id, grant_id
  ) VALUES (
    gen_random_uuid(), reply_message_id, 'axiom_runtime',
    message_row.sender_runtime_id, message_row.grant_id
  );

  UPDATE axiom_private.deliveries AS delivery
  SET status = 'acked',
      lease_token_sha256 = NULL,
      lease_expires_at = NULL,
      completed_at = clock_timestamp()
  WHERE delivery.delivery_id = p_delivery_id;

  UPDATE axiom_private.messages AS message
  SET status = 'completed', updated_at = clock_timestamp()
  WHERE message.message_id = message_row.message_id;

  RETURN reply_message_id;
END;
$complete_nova_delivery$;

REVOKE ALL ON FUNCTION axiom_private.claim_next_for_nova(integer)
  FROM PUBLIC, ed_nova_mailbox_login, ed_axiom_runtime, ed_axiom_login;
REVOKE ALL ON FUNCTION axiom_private.renew_nova_lease(uuid, text, bigint, integer)
  FROM PUBLIC, ed_nova_mailbox_login, ed_axiom_runtime, ed_axiom_login;
REVOKE ALL ON FUNCTION axiom_private.complete_nova_delivery(uuid, text, bigint, bytea, jsonb, text)
  FROM PUBLIC, ed_nova_mailbox_login, ed_axiom_runtime, ed_axiom_login;

GRANT EXECUTE ON FUNCTION axiom_private.claim_next_for_nova(integer)
  TO ed_nova_mailbox_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.renew_nova_lease(uuid, text, bigint, integer)
  TO ed_nova_mailbox_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.complete_nova_delivery(uuid, text, bigint, bytea, jsonb, text)
  TO ed_nova_mailbox_runtime;

RESET ROLE;
DO $revoke_axiom_owner_membership$
DECLARE
  grantor_name text;
BEGIN
  FOR grantor_name IN
    SELECT DISTINCT grantor_role.rolname
    FROM pg_auth_members AS membership
    JOIN pg_roles AS member_role ON member_role.oid = membership.member
    JOIN pg_roles AS granted_role ON granted_role.oid = membership.roleid
    JOIN pg_roles AS grantor_role ON grantor_role.oid = membership.grantor
    WHERE member_role.rolname = current_user
      AND granted_role.rolname = 'ed_axiom_mailbox_owner'
  LOOP
    EXECUTE format(
      'REVOKE ed_axiom_mailbox_owner FROM CURRENT_USER GRANTED BY %I',
      grantor_name
    );
  END LOOP;
END;
$revoke_axiom_owner_membership$;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0035_nova_mailbox_delivery_service')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
