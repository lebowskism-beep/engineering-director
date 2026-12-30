-- Qualify DML target columns that collide with RETURNS TABLE output variables.
BEGIN;

SET ROLE ed_axiom_mailbox_owner;

CREATE OR REPLACE FUNCTION axiom_private.operator_complete_pairing_challenge(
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
AS $operator_complete_pairing_challenge$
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

  UPDATE axiom_private.pairing_challenges AS challenge
  SET status = 'consumed', consumed_at = now_value
  WHERE challenge.challenge_id = p_challenge_id;

  UPDATE axiom_private.runtime_keys AS key_row
  SET status = 'active'
  WHERE key_row.runtime_id = target_runtime_id
    AND key_row.key_id = target_key_id;

  UPDATE axiom_private.runtime_registry AS runtime_row
  SET status = 'active'
  WHERE runtime_row.runtime_id = target_runtime_id;

  INSERT INTO axiom_private.operator_audit_events (
    tenant_id, workspace_id, actor_subject, runtime_id, event_type, details, created_at
  )
  SELECT p_tenant_id, p_workspace_id, actor_subject, target_runtime_id,
         'runtime.paired',
         jsonb_build_object('keyId', target_key_id, 'fingerprintSha256', key_row.fingerprint_sha256),
         now_value
  FROM axiom_private.runtime_keys AS key_row
  WHERE key_row.runtime_id = target_runtime_id AND key_row.key_id = target_key_id;

  RETURN QUERY
  SELECT runtime_row.runtime_id, runtime_row.display_label, key_row.key_id,
         key_row.fingerprint_sha256, runtime_row.status
  FROM axiom_private.runtime_registry AS runtime_row
  JOIN axiom_private.runtime_keys AS key_row
    ON key_row.runtime_id = runtime_row.runtime_id
  WHERE runtime_row.runtime_id = target_runtime_id
    AND key_row.key_id = target_key_id;
END;
$operator_complete_pairing_challenge$;

CREATE OR REPLACE FUNCTION axiom_private.operator_revoke_workspace_grant(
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
AS $operator_revoke_workspace_grant$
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

  SELECT grant_row.runtime_id INTO target_runtime_id
  FROM axiom_private.workspace_grants AS grant_row
  WHERE grant_row.grant_id = p_grant_id
    AND grant_row.tenant_id = p_tenant_id
    AND grant_row.workspace_id = p_workspace_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Axiom workspace grant was not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1
  FROM axiom_private.runtime_registry AS runtime_row
  WHERE runtime_row.runtime_id = target_runtime_id
  FOR UPDATE;

  SELECT grant_row.status INTO grant_status
  FROM axiom_private.workspace_grants AS grant_row
  WHERE grant_row.grant_id = p_grant_id
    AND grant_row.tenant_id = p_tenant_id
    AND grant_row.workspace_id = p_workspace_id
  FOR UPDATE;

  IF grant_status = 'revoked' THEN
    RETURN QUERY SELECT p_grant_id, target_runtime_id, 'revoked'::text,
                        (SELECT grant_row.revoked_at
                         FROM axiom_private.workspace_grants AS grant_row
                         WHERE grant_row.grant_id = p_grant_id);
    RETURN;
  END IF;

  UPDATE axiom_private.workspace_grants AS grant_row
  SET status = 'revoked', revoked_at = now_value
  WHERE grant_row.grant_id = p_grant_id;

  UPDATE axiom_private.deliveries AS delivery
  SET status = 'cancelled',
      lease_token_sha256 = NULL,
      lease_expires_at = NULL,
      completed_at = now_value
  WHERE delivery.grant_id = p_grant_id
    AND delivery.status IN ('pending', 'leased');

  UPDATE axiom_private.messages AS message
  SET status = 'cancelled', updated_at = now_value
  WHERE message.grant_id = p_grant_id
    AND message.status IN ('pending', 'claimed');

  INSERT INTO axiom_private.operator_audit_events (
    tenant_id, workspace_id, actor_subject, runtime_id, grant_id, event_type, details, created_at
  ) VALUES (
    p_tenant_id, p_workspace_id, actor_subject, target_runtime_id, p_grant_id,
    'workspace_grant.revoked', '{}'::jsonb, now_value
  );

  RETURN QUERY SELECT p_grant_id, target_runtime_id, 'revoked'::text, now_value;
END;
$operator_revoke_workspace_grant$;

RESET ROLE;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0043_axiom_operator_output_column_qualification')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
