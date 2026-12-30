-- Operator-controlled Axiom runtime pairing and workspace grants.
-- All operator functions are SECURITY DEFINER and revalidate the signed
-- workspace-admin context through app_private.verified_axiom_operator_subject.
BEGIN;

DO $preconditions$
BEGIN
  IF to_regprocedure('app_private.verified_axiom_operator_subject(uuid,uuid)') IS NULL
     OR NOT has_function_privilege(
       'ed_axiom_mailbox_owner',
       'app_private.verified_axiom_operator_subject(uuid,uuid)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Verified Axiom workspace-admin context helper must be provisioned before migration 0040';
  END IF;
END;
$preconditions$;

SET ROLE ed_axiom_mailbox_owner;

ALTER TABLE axiom_private.runtime_keys
  DROP CONSTRAINT runtime_keys_status_check;
ALTER TABLE axiom_private.runtime_keys
  ADD CONSTRAINT runtime_keys_status_check
  CHECK (status IN ('pending', 'active', 'retired', 'revoked'));

CREATE TABLE axiom_private.operator_audit_events (
  event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  actor_subject text NOT NULL CHECK (
    length(actor_subject) BETWEEN 1 AND 255
    AND actor_subject !~ '[[:cntrl:]]'
  ),
  runtime_id uuid NOT NULL REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  grant_id uuid REFERENCES axiom_private.workspace_grants(grant_id) ON DELETE RESTRICT,
  event_type text NOT NULL CHECK (event_type IN (
    'runtime.pairing_challenge_created',
    'runtime.paired',
    'workspace_grant.created',
    'workspace_grant.revoked'
  )),
  details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    jsonb_typeof(details) = 'object'
    AND octet_length(details::text) <= 4096
  ),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX operator_audit_events_workspace_created_idx
  ON axiom_private.operator_audit_events(tenant_id, workspace_id, created_at DESC);

ALTER TABLE axiom_private.operator_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.operator_audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY operator_audit_events_owner_policy
  ON axiom_private.operator_audit_events
  FOR ALL TO ed_axiom_mailbox_owner
  USING (true) WITH CHECK (true);
REVOKE ALL ON axiom_private.operator_audit_events FROM PUBLIC, ed_runtime, ed_axiom_runtime, ed_nova_mailbox_runtime;

CREATE FUNCTION axiom_private.operator_create_pairing_challenge(
  p_tenant_id uuid,
  p_workspace_id uuid,
  p_runtime_id uuid,
  p_challenge_id uuid,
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
  fingerprint_sha256 text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, pg_temp
AS $function$
DECLARE
  actor_subject text;
  created_value timestamptz := clock_timestamp();
BEGIN
  actor_subject := app_private.verified_axiom_operator_subject(p_tenant_id, p_workspace_id);
  IF actor_subject IS NULL THEN
    RAISE EXCEPTION 'Workspace owner/admin approval is required' USING ERRCODE = '42501';
  END IF;
  IF p_runtime_id IS NULL OR p_challenge_id IS NULL
     OR p_key_id IS NULL OR p_key_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_display_label IS NULL OR length(p_display_label) NOT BETWEEN 1 AND 80
     OR p_display_label <> btrim(p_display_label)
     OR p_display_label ~ '[[:cntrl:]]'
     OR p_challenge_bytes IS NULL OR octet_length(p_challenge_bytes) <> 32
     OR p_fingerprint_sha256 IS NULL
     OR p_fingerprint_sha256 !~ '^[0-9a-f]{64}$'
     OR p_public_key_pem IS NULL
     OR encode(pg_catalog.sha256(convert_to(p_public_key_pem, 'UTF8')), 'hex') <> p_fingerprint_sha256 THEN
    RAISE EXCEPTION 'Invalid Axiom pairing challenge input' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM axiom_private.pairing_challenges AS pending
    WHERE pending.tenant_id = p_tenant_id
      AND pending.workspace_id = p_workspace_id
      AND pending.approved_by_subject = actor_subject
      AND pending.status = 'pending'
      AND pending.expires_at > created_value
  ) THEN
    RAISE EXCEPTION 'An unexpired Axiom pairing challenge already exists for this operator and workspace'
      USING ERRCODE = '55000';
  END IF;

  INSERT INTO axiom_private.runtime_registry (
    runtime_id, display_label, runtime_version, environment, instance_id,
    status, created_at
  ) VALUES (
    p_runtime_id, p_display_label, p_runtime_version, p_environment, p_instance_id,
    'pending', created_value
  );

  INSERT INTO axiom_private.runtime_keys (
    runtime_id, key_id, public_key_pem, fingerprint_sha256, status, created_at
  ) VALUES (
    p_runtime_id, p_key_id, p_public_key_pem, p_fingerprint_sha256, 'pending', created_value
  );

  INSERT INTO axiom_private.pairing_challenges (
    challenge_id, runtime_id, tenant_id, workspace_id, approved_by_subject,
    key_id, challenge_bytes, status, created_at, expires_at
  ) VALUES (
    p_challenge_id, p_runtime_id, p_tenant_id, p_workspace_id, actor_subject,
    p_key_id, p_challenge_bytes, 'pending', created_value,
    created_value + interval '5 minutes'
  );

  INSERT INTO axiom_private.operator_audit_events (
    tenant_id, workspace_id, actor_subject, runtime_id, event_type, details, created_at
  ) VALUES (
    p_tenant_id, p_workspace_id, actor_subject, p_runtime_id,
    'runtime.pairing_challenge_created',
    jsonb_build_object('keyId', p_key_id, 'fingerprintSha256', p_fingerprint_sha256),
    created_value
  );

  RETURN QUERY SELECT
    p_challenge_id, p_runtime_id, p_tenant_id, p_workspace_id, actor_subject,
    p_key_id, p_challenge_bytes, created_value + interval '5 minutes',
    p_public_key_pem, p_fingerprint_sha256;
END;
$function$;

CREATE FUNCTION axiom_private.operator_get_pairing_challenge(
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
AS $function$
DECLARE
  actor_subject text;
  target_runtime_id uuid;
  target_key_id text;
  runtime_status text;
  key_status text;
  challenge_status text;
  challenge_actor text;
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
    AND runtime_status = 'pending'
    AND key_status = 'pending'
  FOR UPDATE OF pc, rk;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Axiom pairing challenge is expired, consumed, or no longer valid'
      USING ERRCODE = '55000';
  END IF;
END;
$function$;

CREATE FUNCTION axiom_private.operator_complete_pairing_challenge(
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
AS $function$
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
     OR challenge_expiry <= now_value
     OR runtime_status IS DISTINCT FROM 'pending'
     OR key_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'Axiom pairing challenge is expired, consumed, or no longer valid'
      USING ERRCODE = '55000';
  END IF;

  UPDATE axiom_private.pairing_challenges
  SET status = 'consumed', consumed_at = now_value
  WHERE challenge_id = p_challenge_id;

  UPDATE axiom_private.runtime_keys
  SET status = 'active'
  WHERE runtime_id = target_runtime_id AND key_id = target_key_id;

  UPDATE axiom_private.runtime_registry
  SET status = 'active'
  WHERE runtime_id = target_runtime_id;

  INSERT INTO axiom_private.operator_audit_events (
    tenant_id, workspace_id, actor_subject, runtime_id, event_type, details, created_at
  )
  SELECT p_tenant_id, p_workspace_id, actor_subject, target_runtime_id,
         'runtime.paired',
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
$function$;

CREATE FUNCTION axiom_private.operator_create_workspace_grant(
  p_tenant_id uuid,
  p_workspace_id uuid,
  p_runtime_id uuid,
  p_capabilities text[],
  p_expires_at timestamptz
)
RETURNS TABLE (
  grant_id uuid,
  runtime_id uuid,
  tenant_id uuid,
  workspace_id uuid,
  capabilities text[],
  approved_by_subject text,
  status text,
  expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, pg_temp
AS $function$
DECLARE
  actor_subject text;
  runtime_status text;
  active_key_count integer;
  new_grant_id uuid := gen_random_uuid();
  created_value timestamptz := clock_timestamp();
BEGIN
  actor_subject := app_private.verified_axiom_operator_subject(p_tenant_id, p_workspace_id);
  IF actor_subject IS NULL THEN
    RAISE EXCEPTION 'Workspace owner/admin approval is required' USING ERRCODE = '42501';
  END IF;
  IF p_capabilities IS NULL
     OR cardinality(p_capabilities) NOT BETWEEN 1 AND 2
     OR NOT (p_capabilities <@ ARRAY['message.send', 'message.receive']::text[])
     OR cardinality(p_capabilities) <> (
       SELECT count(DISTINCT capability) FROM unnest(p_capabilities) AS capability
     )
     OR p_expires_at IS NULL
     OR p_expires_at <= created_value
     OR p_expires_at > created_value + interval '365 days' THEN
    RAISE EXCEPTION 'Invalid Axiom workspace grant capabilities or expiry' USING ERRCODE = '22023';
  END IF;

  SELECT rr.status INTO runtime_status
  FROM axiom_private.runtime_registry AS rr
  WHERE rr.runtime_id = p_runtime_id
  FOR UPDATE;
  IF runtime_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Axiom runtime must be paired and active before a workspace grant can be issued'
      USING ERRCODE = '55000';
  END IF;

  SELECT count(*) INTO active_key_count
  FROM axiom_private.runtime_keys AS rk
  WHERE rk.runtime_id = p_runtime_id AND rk.status = 'active';
  IF active_key_count = 0 THEN
    RAISE EXCEPTION 'Axiom runtime has no active public key' USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM axiom_private.pairing_challenges AS pc
    WHERE pc.runtime_id = p_runtime_id
      AND pc.tenant_id = p_tenant_id
      AND pc.workspace_id = p_workspace_id
      AND pc.status = 'consumed'
  ) THEN
    RAISE EXCEPTION 'Axiom runtime has not completed pairing for this workspace'
      USING ERRCODE = '55000';
  END IF;

  INSERT INTO axiom_private.workspace_grants (
    grant_id, runtime_id, tenant_id, workspace_id, capabilities,
    approved_by_subject, status, created_at, expires_at
  ) VALUES (
    new_grant_id, p_runtime_id, p_tenant_id, p_workspace_id, p_capabilities,
    actor_subject, 'active', created_value, p_expires_at
  );

  INSERT INTO axiom_private.operator_audit_events (
    tenant_id, workspace_id, actor_subject, runtime_id, grant_id, event_type, details, created_at
  ) VALUES (
    p_tenant_id, p_workspace_id, actor_subject, p_runtime_id, new_grant_id,
    'workspace_grant.created',
    jsonb_build_object('capabilities', p_capabilities, 'expiresAt', p_expires_at),
    created_value
  );

  RETURN QUERY SELECT new_grant_id, p_runtime_id, p_tenant_id, p_workspace_id,
                      p_capabilities, actor_subject, 'active'::text, p_expires_at;
END;
$function$;

CREATE FUNCTION axiom_private.operator_revoke_workspace_grant(
  p_tenant_id uuid,
  p_workspace_id uuid,
  p_grant_id uuid
)
RETURNS TABLE (
  grant_id uuid,
  runtime_id uuid,
  status text,
  revoked_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, pg_temp
AS $function$
DECLARE
  actor_subject text;
  target_runtime_id uuid;
  grant_status text;
  now_value timestamptz := clock_timestamp();
BEGIN
  actor_subject := app_private.verified_axiom_operator_subject(p_tenant_id, p_workspace_id);
  IF actor_subject IS NULL THEN
    RAISE EXCEPTION 'Workspace owner/admin approval is required' USING ERRCODE = '42501';
  END IF;

  SELECT wg.runtime_id INTO target_runtime_id
  FROM axiom_private.workspace_grants AS wg
  WHERE wg.grant_id = p_grant_id
    AND wg.tenant_id = p_tenant_id
    AND wg.workspace_id = p_workspace_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Axiom workspace grant was not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1 FROM axiom_private.runtime_registry
  WHERE runtime_id = target_runtime_id
  FOR UPDATE;

  SELECT wg.status INTO grant_status
  FROM axiom_private.workspace_grants AS wg
  WHERE wg.grant_id = p_grant_id
    AND wg.tenant_id = p_tenant_id
    AND wg.workspace_id = p_workspace_id
  FOR UPDATE;

  IF grant_status = 'revoked' THEN
    RETURN QUERY SELECT p_grant_id, target_runtime_id, 'revoked'::text,
                        (SELECT wg.revoked_at FROM axiom_private.workspace_grants AS wg WHERE wg.grant_id = p_grant_id);
    RETURN;
  END IF;

  UPDATE axiom_private.workspace_grants
  SET status = 'revoked', revoked_at = now_value
  WHERE grant_id = p_grant_id;

  UPDATE axiom_private.deliveries
  SET status = 'cancelled',
      lease_token_sha256 = NULL,
      lease_expires_at = NULL,
      completed_at = now_value
  WHERE grant_id = p_grant_id
    AND status IN ('pending', 'leased');

  UPDATE axiom_private.messages
  SET status = 'cancelled', updated_at = now_value
  WHERE grant_id = p_grant_id
    AND status IN ('pending', 'claimed');

  INSERT INTO axiom_private.operator_audit_events (
    tenant_id, workspace_id, actor_subject, runtime_id, grant_id, event_type, details, created_at
  ) VALUES (
    p_tenant_id, p_workspace_id, actor_subject, target_runtime_id, p_grant_id,
    'workspace_grant.revoked', '{}'::jsonb, now_value
  );

  RETURN QUERY SELECT p_grant_id, target_runtime_id, 'revoked'::text, now_value;
END;
$function$;

CREATE FUNCTION axiom_private.operator_list_workspace_runtimes(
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
  grant_id uuid,
  capabilities text[],
  grant_status text,
  grant_expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, pg_temp
AS $function$
DECLARE
  actor_subject text;
BEGIN
  actor_subject := app_private.verified_axiom_operator_subject(p_tenant_id, p_workspace_id);
  IF actor_subject IS NULL THEN
    RAISE EXCEPTION 'Workspace owner/admin approval is required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT rr.runtime_id, rr.display_label, rr.runtime_version, rr.environment,
         rr.instance_id, rr.status, rr.last_seen_at,
         rk.key_id, rk.fingerprint_sha256, rk.status,
         wg.grant_id, wg.capabilities, wg.status, wg.expires_at
  FROM axiom_private.workspace_grants AS wg
  JOIN axiom_private.runtime_registry AS rr ON rr.runtime_id = wg.runtime_id
  LEFT JOIN LATERAL (
    SELECT key_row.key_id, key_row.fingerprint_sha256, key_row.status
    FROM axiom_private.runtime_keys AS key_row
    WHERE key_row.runtime_id = rr.runtime_id
    ORDER BY key_row.created_at DESC
    LIMIT 1
  ) AS rk ON true
  WHERE wg.tenant_id = p_tenant_id
    AND wg.workspace_id = p_workspace_id
  ORDER BY wg.created_at DESC;
END;
$function$;

REVOKE ALL ON FUNCTION axiom_private.operator_create_pairing_challenge(
  uuid, uuid, uuid, uuid, text, text, text, text, bytea, text, text, text
) FROM PUBLIC;
REVOKE ALL ON FUNCTION axiom_private.operator_get_pairing_challenge(uuid, uuid, uuid)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION axiom_private.operator_complete_pairing_challenge(uuid, uuid, uuid)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION axiom_private.operator_create_workspace_grant(uuid, uuid, uuid, text[], timestamptz)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION axiom_private.operator_revoke_workspace_grant(uuid, uuid, uuid)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION axiom_private.operator_list_workspace_runtimes(uuid, uuid)
  FROM PUBLIC;

GRANT USAGE ON SCHEMA axiom_private TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.operator_create_pairing_challenge(
  uuid, uuid, uuid, uuid, text, text, text, text, bytea, text, text, text
) TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.operator_get_pairing_challenge(uuid, uuid, uuid)
  TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.operator_complete_pairing_challenge(uuid, uuid, uuid)
  TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.operator_create_workspace_grant(uuid, uuid, uuid, text[], timestamptz)
  TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.operator_revoke_workspace_grant(uuid, uuid, uuid)
  TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.operator_list_workspace_runtimes(uuid, uuid)
  TO ed_runtime;

RESET ROLE;
COMMIT;
