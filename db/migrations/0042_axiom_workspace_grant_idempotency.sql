-- Make workspace-grant approval retries idempotent and serialize grant replacement.
BEGIN;

SET ROLE ed_axiom_mailbox_owner;

CREATE OR REPLACE FUNCTION axiom_private.operator_create_workspace_grant(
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
AS $operator_create_workspace_grant$
DECLARE
  actor_subject text;
  runtime_status text;
  normalized_capabilities text[];
  new_grant_id uuid := gen_random_uuid();
  created_value timestamptz := clock_timestamp();
  existing_grant axiom_private.workspace_grants%ROWTYPE;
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

  SELECT array_agg(capability ORDER BY capability)
  INTO normalized_capabilities
  FROM unnest(p_capabilities) AS capability;

  -- The runtime row is the serialization point for create/replay/revoke of
  -- grants. Revocation takes this same lock before the grant row.
  SELECT rr.status INTO runtime_status
  FROM axiom_private.runtime_registry AS rr
  WHERE rr.runtime_id = p_runtime_id
  FOR UPDATE;
  IF runtime_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Axiom runtime must be paired and active before a workspace grant can be issued'
      USING ERRCODE = '55000';
  END IF;

  PERFORM 1
  FROM axiom_private.runtime_keys AS rk
  WHERE rk.runtime_id = p_runtime_id AND rk.status = 'active'
  ORDER BY rk.key_id
  LIMIT 1
  FOR SHARE;
  IF NOT FOUND THEN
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

  UPDATE axiom_private.workspace_grants AS wg
  SET status = 'expired'
  WHERE wg.runtime_id = p_runtime_id
    AND wg.tenant_id = p_tenant_id
    AND wg.workspace_id = p_workspace_id
    AND wg.status = 'active'
    AND wg.expires_at <= created_value;

  SELECT wg.* INTO existing_grant
  FROM axiom_private.workspace_grants AS wg
  WHERE wg.runtime_id = p_runtime_id
    AND wg.tenant_id = p_tenant_id
    AND wg.workspace_id = p_workspace_id
    AND wg.status = 'active'
    AND wg.expires_at > created_value
  ORDER BY wg.created_at DESC, wg.grant_id
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    IF existing_grant.capabilities IS DISTINCT FROM normalized_capabilities
       OR existing_grant.expires_at IS DISTINCT FROM p_expires_at
       OR existing_grant.approved_by_subject IS DISTINCT FROM actor_subject THEN
      RAISE EXCEPTION 'An active Axiom workspace grant already exists; revoke it before changing capabilities or expiry'
        USING ERRCODE = '55000';
    END IF;

    RETURN QUERY SELECT existing_grant.grant_id, existing_grant.runtime_id,
                        existing_grant.tenant_id, existing_grant.workspace_id,
                        existing_grant.capabilities, existing_grant.approved_by_subject,
                        existing_grant.status, existing_grant.expires_at;
    RETURN;
  END IF;

  INSERT INTO axiom_private.workspace_grants (
    grant_id, runtime_id, tenant_id, workspace_id, capabilities,
    approved_by_subject, status, created_at, expires_at
  ) VALUES (
    new_grant_id, p_runtime_id, p_tenant_id, p_workspace_id, normalized_capabilities,
    actor_subject, 'active', created_value, p_expires_at
  );

  INSERT INTO axiom_private.operator_audit_events (
    tenant_id, workspace_id, actor_subject, runtime_id, grant_id, event_type, details, created_at
  ) VALUES (
    p_tenant_id, p_workspace_id, actor_subject, p_runtime_id, new_grant_id,
    'workspace_grant.created',
    jsonb_build_object('capabilities', normalized_capabilities, 'expiresAt', p_expires_at),
    created_value
  );

  RETURN QUERY SELECT new_grant_id, p_runtime_id, p_tenant_id, p_workspace_id,
                      p_capabilities, actor_subject, 'active'::text, p_expires_at;
END;
$operator_create_workspace_grant$;

RESET ROLE;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0042_axiom_workspace_grant_idempotency')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
