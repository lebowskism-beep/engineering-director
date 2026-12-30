-- Idempotent operator pairing-challenge creation and immutable audit enforcement.
-- The underlying operator pairing/grant functions are introduced by migration 0040.
BEGIN;

SET ROLE ed_axiom_mailbox_owner;

CREATE TABLE axiom_private.operator_pairing_idempotency (
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  actor_subject text NOT NULL CHECK (
    length(actor_subject) BETWEEN 1 AND 255
    AND actor_subject !~ '[[:cntrl:]]'
  ),
  idempotency_key uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
  runtime_id uuid NOT NULL REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  challenge_id uuid NOT NULL REFERENCES axiom_private.pairing_challenges(challenge_id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, workspace_id, actor_subject, idempotency_key),
  UNIQUE (runtime_id),
  UNIQUE (challenge_id)
);
ALTER TABLE axiom_private.operator_pairing_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.operator_pairing_idempotency FORCE ROW LEVEL SECURITY;
CREATE POLICY operator_pairing_idempotency_owner_policy
  ON axiom_private.operator_pairing_idempotency
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
REVOKE ALL ON axiom_private.operator_pairing_idempotency
  FROM PUBLIC, ed_runtime, ed_axiom_runtime, ed_axiom_login,
       ed_nova_mailbox_runtime, ed_nova_mailbox_login;

CREATE FUNCTION axiom_private.reject_operator_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private
AS $reject_operator_audit_mutation$
BEGIN
  RAISE EXCEPTION 'Axiom operator audit events are append-only'
    USING ERRCODE = '55000';
END;
$reject_operator_audit_mutation$;
REVOKE ALL ON FUNCTION axiom_private.reject_operator_audit_mutation()
  FROM PUBLIC, ed_runtime, ed_axiom_runtime, ed_axiom_login,
       ed_nova_mailbox_runtime, ed_nova_mailbox_login;
CREATE TRIGGER operator_audit_events_immutable
  BEFORE UPDATE OR DELETE ON axiom_private.operator_audit_events
  FOR EACH ROW EXECUTE FUNCTION axiom_private.reject_operator_audit_mutation();

CREATE FUNCTION axiom_private.operator_create_pairing_challenge_idempotent(
  p_tenant_id uuid,
  p_workspace_id uuid,
  p_idempotency_key uuid,
  p_key_id text,
  p_display_label text,
  p_public_key_pem text,
  p_fingerprint_sha256 text,
  p_challenge_bytes bytea,
  p_runtime_version text DEFAULT NULL,
  p_environment text DEFAULT NULL,
  p_instance_id text DEFAULT NULL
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
  runtime_status text,
  key_status text,
  challenge_status text,
  replayed boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, app_private, pg_temp
AS $operator_create_pairing_challenge_idempotent$
DECLARE
  actor_subject text;
  request_digest text;
  existing_registration axiom_private.operator_pairing_idempotency%ROWTYPE;
  created_record record;
BEGIN
  IF p_tenant_id IS NULL
     OR p_workspace_id IS NULL
     OR p_idempotency_key IS NULL
     OR p_key_id IS NULL
     OR p_key_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_display_label IS NULL
     OR length(p_display_label) NOT BETWEEN 1 AND 80
     OR p_display_label <> btrim(p_display_label)
     OR p_display_label ~ '[[:cntrl:]]'
     OR p_public_key_pem IS NULL
     OR length(p_public_key_pem) NOT BETWEEN 100 AND 512
     OR p_fingerprint_sha256 IS NULL
     OR p_fingerprint_sha256 !~ '^[0-9a-f]{64}$'
     OR encode(pg_catalog.sha256(convert_to(p_public_key_pem, 'UTF8')), 'hex') <> p_fingerprint_sha256
     OR p_challenge_bytes IS NULL
     OR octet_length(p_challenge_bytes) <> 32
     OR (p_runtime_version IS NOT NULL AND (
       length(p_runtime_version) NOT BETWEEN 1 AND 80
       OR p_runtime_version <> btrim(p_runtime_version)
       OR p_runtime_version ~ '[[:cntrl:]]'
     ))
     OR (p_environment IS NOT NULL AND (
       length(p_environment) NOT BETWEEN 1 AND 80
       OR p_environment <> btrim(p_environment)
       OR p_environment ~ '[[:cntrl:]]'
     ))
     OR (p_instance_id IS NOT NULL AND (
       length(p_instance_id) NOT BETWEEN 1 AND 160
       OR p_instance_id <> btrim(p_instance_id)
       OR p_instance_id ~ '[[:cntrl:]]'
     )) THEN
    RAISE EXCEPTION 'Invalid Axiom pairing registration request' USING ERRCODE = '22023';
  END IF;

  actor_subject := app_private.verified_axiom_operator_subject(p_tenant_id, p_workspace_id);
  IF actor_subject IS NULL THEN
    RAISE EXCEPTION 'Workspace owner/admin approval is required' USING ERRCODE = '42501';
  END IF;

  request_digest := encode(
    pg_catalog.sha256(convert_to(jsonb_build_object(
      'keyId', p_key_id,
      'displayLabel', p_display_label,
      'publicKeyPem', p_public_key_pem,
      'fingerprintSha256', p_fingerprint_sha256,
      'runtimeVersion', p_runtime_version,
      'environment', p_environment,
      'instanceId', p_instance_id
    )::text, 'UTF8')),
    'hex'
  );

  -- Serialize all pending pairings for this operator/workspace, then serialize
  -- retries for the exact idempotency key. The base function's pending check is
  -- therefore race-safe even when two distinct keys arrive concurrently.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'axiom-pairing-scope:' || p_tenant_id::text || ':' ||
      p_workspace_id::text || ':' || actor_subject,
      0
    )
  );

  SELECT * INTO existing_registration
  FROM axiom_private.operator_pairing_idempotency AS registration
  WHERE registration.tenant_id = p_tenant_id
    AND registration.workspace_id = p_workspace_id
    AND registration.actor_subject = actor_subject
    AND registration.idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF existing_registration.request_sha256 <> request_digest THEN
      RAISE EXCEPTION 'Axiom pairing idempotency key was reused with different fields'
        USING ERRCODE = '23505';
    END IF;

    RETURN QUERY
    SELECT pc.challenge_id, pc.runtime_id, pc.tenant_id, pc.workspace_id,
           pc.approved_by_subject, pc.key_id, pc.challenge_bytes, pc.expires_at,
           rk.public_key_pem, rk.fingerprint_sha256, rr.status, rk.status,
           CASE WHEN pc.status = 'pending' AND pc.expires_at <= clock_timestamp()
             THEN 'expired' ELSE pc.status END,
           true
    FROM axiom_private.pairing_challenges AS pc
    JOIN axiom_private.runtime_registry AS rr ON rr.runtime_id = pc.runtime_id
    JOIN axiom_private.runtime_keys AS rk
      ON rk.runtime_id = pc.runtime_id AND rk.key_id = pc.key_id
    WHERE pc.challenge_id = existing_registration.challenge_id
      AND pc.runtime_id = existing_registration.runtime_id
      AND pc.tenant_id = p_tenant_id
      AND pc.workspace_id = p_workspace_id
      AND pc.approved_by_subject = actor_subject
    FOR UPDATE OF rr, rk, pc;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Axiom pairing idempotency record is incomplete'
        USING ERRCODE = '55000';
    END IF;
    RETURN;
  END IF;

  SELECT * INTO created_record
  FROM axiom_private.operator_create_pairing_challenge(
    p_tenant_id,
    p_workspace_id,
    gen_random_uuid(),
    gen_random_uuid(),
    p_key_id,
    p_display_label,
    p_public_key_pem,
    p_fingerprint_sha256,
    p_challenge_bytes,
    p_runtime_version,
    p_environment,
    p_instance_id
  );

  INSERT INTO axiom_private.operator_pairing_idempotency(
    tenant_id, workspace_id, actor_subject, idempotency_key,
    request_sha256, runtime_id, challenge_id
  ) VALUES (
    p_tenant_id, p_workspace_id, actor_subject, p_idempotency_key,
    request_digest, created_record.runtime_id, created_record.challenge_id
  );

  RETURN QUERY
  SELECT pc.challenge_id, pc.runtime_id, pc.tenant_id, pc.workspace_id,
         pc.approved_by_subject, pc.key_id, pc.challenge_bytes, pc.expires_at,
         rk.public_key_pem, rk.fingerprint_sha256, rr.status, rk.status, pc.status, false
  FROM axiom_private.pairing_challenges AS pc
  JOIN axiom_private.runtime_registry AS rr ON rr.runtime_id = pc.runtime_id
  JOIN axiom_private.runtime_keys AS rk
    ON rk.runtime_id = pc.runtime_id AND rk.key_id = pc.key_id
  WHERE pc.challenge_id = created_record.challenge_id
    AND pc.runtime_id = created_record.runtime_id;
END;
$operator_create_pairing_challenge_idempotent$;

CREATE FUNCTION axiom_private.operator_list_workspace_runtime_status(
  p_tenant_id uuid,
  p_workspace_id uuid
)
RETURNS TABLE (
  runtime_id uuid,
  display_label text,
  runtime_version text,
  environment text,
  instance_id text,
  runtime_status text,
  last_seen_at timestamptz,
  key_id text,
  fingerprint_sha256 text,
  key_status text,
  challenge_id uuid,
  approved_by_subject text,
  challenge_status text,
  challenge_expires_at timestamptz,
  grant_id uuid,
  capabilities text[],
  grant_status text,
  grant_expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, pg_temp
AS $operator_list_workspace_runtime_status$
DECLARE
  actor_subject text;
BEGIN
  actor_subject := app_private.verified_axiom_operator_subject(p_tenant_id, p_workspace_id);
  IF actor_subject IS NULL THEN
    RAISE EXCEPTION 'Workspace owner/admin approval is required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT rr.runtime_id,
         rr.display_label,
         rr.runtime_version,
         rr.environment,
         rr.instance_id,
         rr.status,
         rr.last_seen_at,
         latest_key.key_id,
         latest_key.fingerprint_sha256,
         latest_key.status,
         latest_challenge.challenge_id,
         latest_challenge.approved_by_subject,
         CASE WHEN latest_challenge.status = 'pending'
                    AND latest_challenge.expires_at <= clock_timestamp()
           THEN 'expired' ELSE latest_challenge.status END,
         latest_challenge.expires_at,
         latest_grant.grant_id,
         latest_grant.capabilities,
         CASE WHEN latest_grant.status = 'active'
                    AND latest_grant.expires_at <= clock_timestamp()
           THEN 'expired' ELSE latest_grant.status END,
         latest_grant.expires_at
  FROM axiom_private.runtime_registry AS rr
  LEFT JOIN LATERAL (
    SELECT key_row.key_id, key_row.fingerprint_sha256, key_row.status
    FROM axiom_private.runtime_keys AS key_row
    WHERE key_row.runtime_id = rr.runtime_id
    ORDER BY key_row.created_at DESC, key_row.key_id
    LIMIT 1
  ) AS latest_key ON true
  LEFT JOIN LATERAL (
    SELECT challenge_row.challenge_id, challenge_row.approved_by_subject,
           challenge_row.status, challenge_row.expires_at, challenge_row.created_at
    FROM axiom_private.pairing_challenges AS challenge_row
    WHERE challenge_row.runtime_id = rr.runtime_id
      AND challenge_row.tenant_id = p_tenant_id
      AND challenge_row.workspace_id = p_workspace_id
    ORDER BY challenge_row.created_at DESC, challenge_row.challenge_id
    LIMIT 1
  ) AS latest_challenge ON true
  LEFT JOIN LATERAL (
    SELECT grant_row.grant_id, grant_row.capabilities, grant_row.status,
           grant_row.expires_at, grant_row.created_at
    FROM axiom_private.workspace_grants AS grant_row
    WHERE grant_row.runtime_id = rr.runtime_id
      AND grant_row.tenant_id = p_tenant_id
      AND grant_row.workspace_id = p_workspace_id
    ORDER BY grant_row.created_at DESC, grant_row.grant_id
    LIMIT 1
  ) AS latest_grant ON true
  WHERE latest_challenge.challenge_id IS NOT NULL
     OR latest_grant.grant_id IS NOT NULL
  ORDER BY COALESCE(latest_challenge.created_at, latest_grant.created_at) DESC NULLS LAST,
           rr.runtime_id;
END;
$operator_list_workspace_runtime_status$;

REVOKE ALL ON FUNCTION axiom_private.operator_list_workspace_runtime_status(uuid, uuid)
  FROM PUBLIC, ed_axiom_runtime, ed_axiom_login,
       ed_nova_mailbox_runtime, ed_nova_mailbox_login;
GRANT EXECUTE ON FUNCTION axiom_private.operator_list_workspace_runtime_status(uuid, uuid)
  TO ed_runtime;

REVOKE ALL ON FUNCTION axiom_private.operator_create_pairing_challenge(
  uuid, uuid, uuid, uuid, text, text, text, text, bytea, text, text, text
) FROM ed_runtime;
REVOKE ALL ON FUNCTION axiom_private.operator_create_pairing_challenge_idempotent(
  uuid, uuid, uuid, text, text, text, text, bytea, text, text, text
) FROM PUBLIC, ed_axiom_runtime, ed_axiom_login,
       ed_nova_mailbox_runtime, ed_nova_mailbox_login;
GRANT EXECUTE ON FUNCTION axiom_private.operator_create_pairing_challenge_idempotent(
  uuid, uuid, uuid, text, text, text, text, bytea, text, text, text
) TO ed_runtime;

RESET ROLE;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0041_axiom_runtime_registration')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
