-- Human-authorized, idempotent Axiom runtime registration and pairing challenge creation.
-- The application runtime can call only this narrow function; it cannot access Axiom tables.
BEGIN;

SET ROLE ed_axiom_mailbox_owner;

CREATE TABLE axiom_private.operator_registration_idempotency (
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

CREATE TABLE axiom_private.operator_audit_events (
  event_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  actor_subject text NOT NULL CHECK (
    length(actor_subject) BETWEEN 1 AND 255
    AND actor_subject !~ '[[:cntrl:]]'
  ),
  runtime_id uuid REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  event_type text NOT NULL CHECK (
    event_type IN ('runtime.registered', 'pairing.challenge_created')
  ),
  details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    jsonb_typeof(details) = 'object'
    AND octet_length(details::text) <= 4096
  ),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX operator_audit_events_scope_idx
  ON axiom_private.operator_audit_events(tenant_id, workspace_id, created_at DESC);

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

ALTER TABLE axiom_private.operator_registration_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.operator_registration_idempotency FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.operator_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.operator_audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY mailbox_owner_operator_registration_idempotency
  ON axiom_private.operator_registration_idempotency
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_operator_audit_events
  ON axiom_private.operator_audit_events
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);

CREATE FUNCTION axiom_private.register_runtime_with_pairing_challenge(
  p_tenant_id uuid,
  p_workspace_id uuid,
  p_idempotency_key uuid,
  p_display_label text,
  p_runtime_version text,
  p_environment text,
  p_instance_id text,
  p_key_id text,
  p_challenge_bytes bytea
)
RETURNS TABLE (
  runtime_id uuid,
  challenge_id uuid,
  tenant_id uuid,
  workspace_id uuid,
  approved_by_subject text,
  challenge_bytes bytea,
  expires_at timestamptz,
  runtime_status text,
  challenge_status text,
  replayed boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private, app_private, pg_temp
AS $register_runtime_with_pairing_challenge$
DECLARE
  tenant_value uuid;
  workspace_value uuid;
  subject_value text;
  request_digest text;
  existing_registration axiom_private.operator_registration_idempotency%ROWTYPE;
  runtime_value uuid;
  challenge_value uuid;
  challenge_expiry timestamptz;
BEGIN
  IF p_tenant_id IS NULL
     OR p_workspace_id IS NULL
     OR p_idempotency_key IS NULL
     OR p_display_label IS NULL
     OR length(p_display_label) NOT BETWEEN 1 AND 80
     OR p_display_label <> btrim(p_display_label)
     OR p_display_label ~ '[[:cntrl:]]'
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
     ))
     OR p_key_id IS NULL
     OR length(p_key_id) NOT BETWEEN 1 AND 128
     OR p_key_id !~ '^[A-Za-z0-9_-]+$'
     OR p_challenge_bytes IS NULL
     OR octet_length(p_challenge_bytes) <> 32 THEN
    RAISE EXCEPTION 'invalid Axiom runtime registration request' USING ERRCODE = '22023';
  END IF;

  -- The helper verifies both caller-supplied scope values against the
  -- server-signed database context, then locks tenant -> workspace -> membership.
  subject_value := app_private.verified_axiom_operator_subject(p_tenant_id, p_workspace_id);
  IF subject_value IS NULL THEN
    RAISE EXCEPTION 'active workspace owner or admin is required' USING ERRCODE = '42501';
  END IF;
  tenant_value := p_tenant_id;
  workspace_value := p_workspace_id;

  request_digest := encode(
    pg_catalog.sha256(convert_to(jsonb_build_object(
      'displayLabel', p_display_label,
      'runtimeVersion', p_runtime_version,
      'environment', p_environment,
      'instanceId', p_instance_id,
      'keyId', p_key_id
    )::text, 'UTF8')),
    'hex'
  );

  -- Serialize idempotency decisions within this exact operator workspace.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      tenant_value::text || ':' || workspace_value::text || ':' ||
      subject_value || ':' || p_idempotency_key::text,
      0
    )
  );

  SELECT * INTO existing_registration
  FROM axiom_private.operator_registration_idempotency AS registration
  WHERE registration.tenant_id = tenant_value
    AND registration.workspace_id = workspace_value
    AND registration.actor_subject = subject_value
    AND registration.idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF existing_registration.request_sha256 <> request_digest THEN
      RAISE EXCEPTION 'Axiom registration idempotency key was reused with different fields'
        USING ERRCODE = '23505';
    END IF;

    RETURN QUERY
    SELECT runtime.runtime_id,
           challenge.challenge_id,
           challenge.tenant_id,
           challenge.workspace_id,
           challenge.approved_by_subject,
           challenge.challenge_bytes,
           challenge.expires_at,
           runtime.status,
           challenge.status,
           true
    FROM axiom_private.runtime_registry AS runtime
    INNER JOIN axiom_private.pairing_challenges AS challenge
      ON challenge.runtime_id = runtime.runtime_id
    WHERE runtime.runtime_id = existing_registration.runtime_id
      AND challenge.challenge_id = existing_registration.challenge_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Axiom registration idempotency record is incomplete'
        USING ERRCODE = '55000';
    END IF;
    RETURN;
  END IF;

  runtime_value := gen_random_uuid();
  challenge_value := gen_random_uuid();
  challenge_expiry := clock_timestamp() + interval '5 minutes';

  INSERT INTO axiom_private.runtime_registry(
    runtime_id, display_label, runtime_version, environment, instance_id, status
  ) VALUES (
    runtime_value, p_display_label, p_runtime_version, p_environment, p_instance_id, 'pending'
  );

  INSERT INTO axiom_private.pairing_challenges(
    challenge_id, runtime_id, tenant_id, workspace_id, approved_by_subject,
    key_id, challenge_bytes, status, expires_at
  ) VALUES (
    challenge_value, runtime_value, tenant_value, workspace_value, subject_value,
    p_key_id, p_challenge_bytes, 'pending', challenge_expiry
  );

  INSERT INTO axiom_private.operator_registration_idempotency(
    tenant_id, workspace_id, actor_subject, idempotency_key,
    request_sha256, runtime_id, challenge_id
  ) VALUES (
    tenant_value, workspace_value, subject_value, p_idempotency_key,
    request_digest, runtime_value, challenge_value
  );

  INSERT INTO axiom_private.operator_audit_events(
    event_id, tenant_id, workspace_id, actor_subject, runtime_id, event_type, details
  ) VALUES
    (
      gen_random_uuid(), tenant_value, workspace_value, subject_value,
      runtime_value, 'runtime.registered',
      jsonb_build_object('displayLabel', p_display_label, 'runtimeVersion', p_runtime_version,
                         'environment', p_environment, 'instanceId', p_instance_id)
    ),
    (
      gen_random_uuid(), tenant_value, workspace_value, subject_value,
      runtime_value, 'pairing.challenge_created',
      jsonb_build_object('challengeId', challenge_value, 'keyId', p_key_id,
                         'expiresAt', challenge_expiry)
    );

  RETURN QUERY
  SELECT runtime_value, challenge_value, tenant_value, workspace_value,
         subject_value, p_challenge_bytes, challenge_expiry, 'pending', 'pending', false;
END;
$register_runtime_with_pairing_challenge$;

REVOKE ALL ON ALL TABLES IN SCHEMA axiom_private
  FROM PUBLIC, ed_runtime, ed_axiom_runtime, ed_axiom_login,
       ed_nova_mailbox_runtime, ed_nova_mailbox_login;
REVOKE ALL ON FUNCTION axiom_private.register_runtime_with_pairing_challenge(
  uuid, uuid, uuid, text, text, text, text, text, bytea
) FROM PUBLIC, ed_axiom_runtime, ed_axiom_login,
       ed_nova_mailbox_runtime, ed_nova_mailbox_login;

GRANT USAGE ON SCHEMA axiom_private TO ed_runtime;
GRANT EXECUTE ON FUNCTION axiom_private.register_runtime_with_pairing_challenge(
  uuid, uuid, uuid, text, text, text, text, text, bytea
) TO ed_runtime;

RESET ROLE;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0041_axiom_runtime_registration')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
