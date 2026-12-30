-- Isolated Axiom machine identity and durable mailbox storage.
-- Roles are provisioned separately by db/provision/axiom-mailbox-roles.sql
-- under a privileged role administrator. This migration validates that exact
-- role graph; it never creates machine roles or grants the migration identity
-- any runtime authority.
BEGIN;

DO $role_preconditions$
DECLARE
  unexpected_memberships text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ed_axiom_mailbox_owner')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ed_axiom_runtime')
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ed_axiom_login') THEN
    RAISE EXCEPTION 'Axiom mailbox roles must be provisioned before migration 0032';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('ed_axiom_mailbox_owner', 'ed_axiom_runtime', 'ed_axiom_login')
      AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication)
  ) THEN
    RAISE EXCEPTION 'Axiom roles must not have elevated PostgreSQL attributes';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname IN ('ed_axiom_mailbox_owner', 'ed_axiom_runtime')
      AND (rolcanlogin OR rolinherit)
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'ed_axiom_login' AND rolcanlogin AND rolinherit
  ) THEN
    RAISE EXCEPTION 'Axiom owner/runtime must be NOLOGIN NOINHERIT and login must be LOGIN INHERIT';
  END IF;

  IF NOT pg_has_role(current_user, 'ed_axiom_mailbox_owner', 'MEMBER')
     OR NOT EXISTS (
       SELECT 1
       FROM pg_auth_members AS membership
       JOIN pg_roles AS member_role ON member_role.oid = membership.member
       JOIN pg_roles AS granted_role ON granted_role.oid = membership.roleid
       WHERE member_role.rolname = current_user
         AND granted_role.rolname = 'ed_axiom_mailbox_owner'
         AND NOT membership.admin_option
         AND NOT membership.inherit_option
         AND membership.set_option
     ) THEN
    RAISE EXCEPTION 'Migration identity requires explicit SET-only membership in ed_axiom_mailbox_owner';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_auth_members AS membership
    JOIN pg_roles AS member_role ON member_role.oid = membership.member
    JOIN pg_roles AS granted_role ON granted_role.oid = membership.roleid
    WHERE member_role.rolname = 'ed_axiom_login'
      AND granted_role.rolname = 'ed_axiom_runtime'
      AND NOT membership.admin_option
      AND membership.inherit_option
      AND membership.set_option
  ) THEN
    RAISE EXCEPTION 'Axiom login must inherit only its dedicated runtime role';
  END IF;

  SELECT string_agg(
    member_role.rolname || ' -> ' || granted_role.rolname,
    ', ' ORDER BY member_role.rolname, granted_role.rolname
  )
  INTO unexpected_memberships
  FROM pg_auth_members AS membership
  JOIN pg_roles AS member_role ON member_role.oid = membership.member
  JOIN pg_roles AS granted_role ON granted_role.oid = membership.roleid
  WHERE member_role.rolname IN ('ed_axiom_mailbox_owner', 'ed_axiom_runtime')
     OR (granted_role.rolname = 'ed_axiom_mailbox_owner' AND member_role.rolname <> current_user)
     OR granted_role.rolname = 'ed_axiom_login'
     OR (granted_role.rolname = 'ed_axiom_runtime' AND member_role.rolname <> 'ed_axiom_login')
     OR (member_role.rolname = 'ed_axiom_login' AND granted_role.rolname <> 'ed_axiom_runtime');

  IF unexpected_memberships IS NOT NULL THEN
    RAISE EXCEPTION 'Axiom mailbox roles have unexpected direct or transitive memberships: %', unexpected_memberships;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_namespace
    WHERE nspname = 'axiom_private'
      AND nspowner = (SELECT oid FROM pg_roles WHERE rolname = 'ed_axiom_mailbox_owner')
  ) THEN
    RAISE EXCEPTION 'axiom_private schema must be pre-provisioned and owned by ed_axiom_mailbox_owner';
  END IF;
END;
$role_preconditions$;

SET ROLE ed_axiom_mailbox_owner;
REVOKE ALL ON SCHEMA axiom_private FROM PUBLIC;
GRANT USAGE ON SCHEMA axiom_private TO ed_axiom_runtime;

CREATE TABLE axiom_private.runtime_registry (
  runtime_id uuid PRIMARY KEY,
  display_label text NOT NULL CHECK (
    length(display_label) BETWEEN 1 AND 80
    AND display_label = btrim(display_label)
    AND display_label !~ '[[:cntrl:]]'
  ),
  runtime_version text CHECK (runtime_version IS NULL OR length(runtime_version) BETWEEN 1 AND 80),
  environment text CHECK (environment IS NULL OR length(environment) BETWEEN 1 AND 80),
  instance_id text CHECK (instance_id IS NULL OR length(instance_id) BETWEEN 1 AND 160),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'active', 'paused', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_seen_at timestamptz,
  revoked_at timestamptz,
  CHECK (
    (status = 'revoked' AND revoked_at IS NOT NULL)
    OR (status <> 'revoked' AND revoked_at IS NULL)
  )
);

CREATE TABLE axiom_private.pairing_challenges (
  challenge_id uuid PRIMARY KEY,
  runtime_id uuid NOT NULL REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  approved_by_subject text NOT NULL CHECK (
    length(approved_by_subject) BETWEEN 1 AND 255
    AND approved_by_subject !~ '[[:cntrl:]]'
  ),
  key_id text NOT NULL CHECK (
    length(key_id) BETWEEN 1 AND 128
    AND key_id ~ '^[A-Za-z0-9_-]+$'
  ),
  challenge_bytes bytea NOT NULL CHECK (octet_length(challenge_bytes) = 32),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'consumed', 'expired', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '5 minutes'),
  CHECK (
    (status = 'consumed' AND consumed_at IS NOT NULL)
    OR (status <> 'consumed' AND consumed_at IS NULL)
  ),
  UNIQUE (runtime_id, key_id, challenge_id)
);
CREATE INDEX pairing_challenges_pending_idx
  ON axiom_private.pairing_challenges(runtime_id, expires_at)
  WHERE status = 'pending';

CREATE TABLE axiom_private.runtime_keys (
  runtime_id uuid NOT NULL REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  key_id text NOT NULL CHECK (
    length(key_id) BETWEEN 1 AND 128
    AND key_id ~ '^[A-Za-z0-9_-]+$'
  ),
  public_key_pem text NOT NULL CHECK (
    length(public_key_pem) BETWEEN 100 AND 512
    AND public_key_pem LIKE '-----BEGIN PUBLIC KEY-----%'
    AND rtrim(public_key_pem, E'\\r\\n') LIKE '%-----END PUBLIC KEY-----'
  ),
  fingerprint_sha256 text NOT NULL CHECK (fingerprint_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  PRIMARY KEY (runtime_id, key_id),
  CHECK (
    (status = 'revoked' AND revoked_at IS NOT NULL)
    OR (status <> 'revoked' AND revoked_at IS NULL)
  )
);
-- Multiple active keys are allowed during an operator-approved rotation overlap.

CREATE TABLE axiom_private.workspace_grants (
  grant_id uuid PRIMARY KEY,
  runtime_id uuid NOT NULL REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  capabilities text[] NOT NULL CHECK (
    cardinality(capabilities) BETWEEN 1 AND 2
    AND capabilities <@ ARRAY['message.send', 'message.receive']::text[]
  ),
  approved_by_subject text NOT NULL CHECK (
    length(approved_by_subject) BETWEEN 1 AND 255
    AND approved_by_subject !~ '[[:cntrl:]]'
  ),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'expired')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '365 days'),
  CHECK (
    (status = 'revoked' AND revoked_at IS NOT NULL)
    OR (status <> 'revoked' AND revoked_at IS NULL)
  ),
  UNIQUE (grant_id, runtime_id),
  UNIQUE (grant_id, runtime_id, tenant_id, workspace_id)
);
CREATE INDEX workspace_grants_runtime_status_idx
  ON axiom_private.workspace_grants(runtime_id, status, expires_at);
CREATE INDEX workspace_grants_workspace_status_idx
  ON axiom_private.workspace_grants(tenant_id, workspace_id, status, expires_at);

CREATE TABLE axiom_private.messages (
  message_id uuid PRIMARY KEY,
  grant_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  direction text NOT NULL CHECK (direction IN ('to_nova', 'to_axiom')),
  sender_runtime_id uuid REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  recipient_runtime_id uuid REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  correlation_id uuid NOT NULL,
  idempotency_key uuid NOT NULL,
  schema_version integer NOT NULL CHECK (schema_version = 1),
  payload_bytes bytea NOT NULL CHECK (octet_length(payload_bytes) BETWEEN 2 AND 16384),
  payload jsonb NOT NULL CHECK (
    jsonb_typeof(payload) = 'object'
    AND octet_length(payload::text) <= 16384
  ),
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'claimed', 'completed', 'rejected', 'cancelled', 'expired')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (grant_id, sender_runtime_id, tenant_id, workspace_id)
    REFERENCES axiom_private.workspace_grants(grant_id, runtime_id, tenant_id, workspace_id)
    DEFERRABLE INITIALLY IMMEDIATE,
  FOREIGN KEY (grant_id, recipient_runtime_id, tenant_id, workspace_id)
    REFERENCES axiom_private.workspace_grants(grant_id, runtime_id, tenant_id, workspace_id)
    DEFERRABLE INITIALLY IMMEDIATE,
  CHECK (
    (direction = 'to_nova' AND sender_runtime_id IS NOT NULL AND recipient_runtime_id IS NULL)
    OR (direction = 'to_axiom' AND sender_runtime_id IS NULL AND recipient_runtime_id IS NOT NULL)
  ),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '24 hours')
);
CREATE UNIQUE INDEX messages_runtime_idempotency_idx
  ON axiom_private.messages(grant_id, sender_runtime_id, idempotency_key)
  WHERE direction = 'to_nova';
CREATE INDEX messages_nova_pending_idx
  ON axiom_private.messages(created_at, expires_at)
  WHERE direction = 'to_nova' AND status = 'pending';
CREATE INDEX messages_axiom_pending_idx
  ON axiom_private.messages(recipient_runtime_id, grant_id, created_at)
  WHERE direction = 'to_axiom' AND status IN ('pending', 'claimed');

CREATE TABLE axiom_private.deliveries (
  delivery_id uuid PRIMARY KEY,
  message_id uuid NOT NULL UNIQUE REFERENCES axiom_private.messages(message_id) ON DELETE RESTRICT,
  recipient_kind text NOT NULL CHECK (recipient_kind IN ('nova_service', 'axiom_runtime')),
  recipient_runtime_id uuid REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  grant_id uuid NOT NULL REFERENCES axiom_private.workspace_grants(grant_id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'leased', 'acked', 'rejected', 'cancelled', 'expired')),
  lease_token_sha256 text CHECK (
    lease_token_sha256 IS NULL OR lease_token_sha256 ~ '^[0-9a-f]{64}$'
  ),
  fencing_generation bigint NOT NULL DEFAULT 0 CHECK (fencing_generation >= 0),
  claimed_at timestamptz,
  lease_expires_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (grant_id, recipient_runtime_id)
    REFERENCES axiom_private.workspace_grants(grant_id, runtime_id) ON DELETE RESTRICT,
  CHECK (
    (recipient_kind = 'nova_service' AND recipient_runtime_id IS NULL)
    OR (recipient_kind = 'axiom_runtime' AND recipient_runtime_id IS NOT NULL)
  ),
  CHECK (
    (status = 'pending' AND lease_token_sha256 IS NULL AND lease_expires_at IS NULL AND completed_at IS NULL)
    OR (status = 'leased' AND lease_token_sha256 IS NOT NULL AND lease_expires_at IS NOT NULL AND completed_at IS NULL)
    OR (status IN ('acked', 'rejected', 'cancelled', 'expired') AND completed_at IS NOT NULL)
  )
);
CREATE INDEX deliveries_runtime_pending_idx
  ON axiom_private.deliveries(recipient_kind, recipient_runtime_id, grant_id, created_at)
  WHERE status IN ('pending', 'leased');

CREATE FUNCTION axiom_private.enforce_delivery_recipient()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private
AS $delivery_guard$
DECLARE
  message_row axiom_private.messages%ROWTYPE;
BEGIN
  SELECT * INTO message_row
  FROM axiom_private.messages
  WHERE message_id = NEW.message_id
  FOR KEY SHARE;

  IF NOT FOUND OR NEW.grant_id <> message_row.grant_id THEN
    RAISE EXCEPTION 'delivery message or grant does not match';
  END IF;

  IF message_row.direction = 'to_nova' THEN
    IF NEW.recipient_kind <> 'nova_service'
       OR NEW.recipient_runtime_id IS NOT NULL
       OR message_row.sender_runtime_id IS NULL THEN
      RAISE EXCEPTION 'outbound Nova delivery recipient is invalid';
    END IF;
  ELSIF message_row.direction = 'to_axiom' THEN
    IF NEW.recipient_kind <> 'axiom_runtime'
       OR NEW.recipient_runtime_id IS NULL
       OR NEW.recipient_runtime_id <> message_row.recipient_runtime_id THEN
      RAISE EXCEPTION 'inbound Axiom delivery recipient is invalid';
    END IF;
  ELSE
    RAISE EXCEPTION 'message direction is invalid';
  END IF;

  RETURN NEW;
END;
$delivery_guard$;

CREATE TRIGGER deliveries_recipient_guard
  BEFORE INSERT OR UPDATE OF message_id, recipient_kind, recipient_runtime_id, grant_id
  ON axiom_private.deliveries
  FOR EACH ROW EXECUTE FUNCTION axiom_private.enforce_delivery_recipient();
REVOKE ALL ON FUNCTION axiom_private.enforce_delivery_recipient() FROM PUBLIC, ed_axiom_runtime, ed_axiom_login;

CREATE TABLE axiom_private.request_nonces (
  runtime_id uuid NOT NULL,
  key_id text NOT NULL CHECK (length(key_id) BETWEEN 1 AND 128),
  request_id uuid NOT NULL,
  nonce text NOT NULL CHECK (nonce ~ '^[A-Za-z0-9_-]{22,128}$'),
  route text NOT NULL CHECK (
    route IN (
      '/api/axiom/v1/send',
      '/api/axiom/v1/poll',
      '/api/axiom/v1/ack',
      '/api/axiom/v1/status'
    )
  ),
  body_sha256 text NOT NULL CHECK (body_sha256 ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (runtime_id, nonce),
  UNIQUE (runtime_id, request_id),
  FOREIGN KEY (runtime_id, key_id)
    REFERENCES axiom_private.runtime_keys(runtime_id, key_id) ON DELETE RESTRICT,
  CHECK (expires_at > consumed_at AND expires_at <= consumed_at + interval '10 minutes')
);
CREATE INDEX request_nonces_expiry_idx ON axiom_private.request_nonces(expires_at);

ALTER TABLE axiom_private.runtime_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.runtime_registry FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.pairing_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.pairing_challenges FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.runtime_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.runtime_keys FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.workspace_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.workspace_grants FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.messages FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.deliveries FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.request_nonces ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.request_nonces FORCE ROW LEVEL SECURITY;

CREATE POLICY mailbox_owner_runtime_registry ON axiom_private.runtime_registry
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_pairing_challenges ON axiom_private.pairing_challenges
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_runtime_keys ON axiom_private.runtime_keys
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_workspace_grants ON axiom_private.workspace_grants
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_messages ON axiom_private.messages
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_deliveries ON axiom_private.deliveries
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_request_nonces ON axiom_private.request_nonces
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);

REVOKE ALL ON ALL TABLES IN SCHEMA axiom_private FROM PUBLIC, ed_axiom_runtime, ed_axiom_login;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA axiom_private FROM PUBLIC, ed_axiom_runtime, ed_axiom_login;
RESET ROLE;


INSERT INTO app.schema_migrations (migration_id)
VALUES ('0032_axiom_runtime_mailbox_storage')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;

  ),
  fingerprint_sha256 text NOT NULL CHECK (fingerprint_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  PRIMARY KEY (runtime_id, key_id),
  CHECK (
    (status = 'revoked' AND revoked_at IS NOT NULL)
    OR (status <> 'revoked' AND revoked_at IS NULL)
  )
);
-- Multiple active keys are allowed during an operator-approved rotation overlap.

CREATE TABLE axiom_private.workspace_grants (
  grant_id uuid PRIMARY KEY,
  runtime_id uuid NOT NULL REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  capabilities text[] NOT NULL CHECK (
    cardinality(capabilities) BETWEEN 1 AND 2
    AND capabilities <@ ARRAY['message.send', 'message.receive']::text[]
  ),
  approved_by_subject text NOT NULL CHECK (
    length(approved_by_subject) BETWEEN 1 AND 255
    AND approved_by_subject !~ '[[:cntrl:]]'
  ),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'expired')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '365 days'),
  CHECK (
    (status = 'revoked' AND revoked_at IS NOT NULL)
    OR (status <> 'revoked' AND revoked_at IS NULL)
  ),
  UNIQUE (grant_id, runtime_id),
  UNIQUE (grant_id, runtime_id, tenant_id, workspace_id)
);
CREATE INDEX workspace_grants_runtime_status_idx
  ON axiom_private.workspace_grants(runtime_id, status, expires_at);
CREATE INDEX workspace_grants_workspace_status_idx
  ON axiom_private.workspace_grants(tenant_id, workspace_id, status, expires_at);

CREATE TABLE axiom_private.messages (
  message_id uuid PRIMARY KEY,
  grant_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  direction text NOT NULL CHECK (direction IN ('to_nova', 'to_axiom')),
  sender_runtime_id uuid REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  recipient_runtime_id uuid REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  correlation_id uuid NOT NULL,
  idempotency_key uuid NOT NULL,
  schema_version integer NOT NULL CHECK (schema_version = 1),
  payload_bytes bytea NOT NULL CHECK (octet_length(payload_bytes) BETWEEN 2 AND 16384),
  payload jsonb NOT NULL CHECK (
    jsonb_typeof(payload) = 'object'
    AND octet_length(payload::text) <= 16384
  ),
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'claimed', 'completed', 'rejected', 'cancelled', 'expired')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (grant_id, sender_runtime_id, tenant_id, workspace_id)
    REFERENCES axiom_private.workspace_grants(grant_id, runtime_id, tenant_id, workspace_id)
    DEFERRABLE INITIALLY IMMEDIATE,
  FOREIGN KEY (grant_id, recipient_runtime_id, tenant_id, workspace_id)
    REFERENCES axiom_private.workspace_grants(grant_id, runtime_id, tenant_id, workspace_id)
    DEFERRABLE INITIALLY IMMEDIATE,
  CHECK (
    (direction = 'to_nova' AND sender_runtime_id IS NOT NULL AND recipient_runtime_id IS NULL)
    OR (direction = 'to_axiom' AND sender_runtime_id IS NULL AND recipient_runtime_id IS NOT NULL)
  ),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '24 hours')
);
CREATE UNIQUE INDEX messages_runtime_idempotency_idx
  ON axiom_private.messages(grant_id, sender_runtime_id, idempotency_key)
  WHERE direction = 'to_nova';
CREATE INDEX messages_nova_pending_idx
  ON axiom_private.messages(created_at, expires_at)
  WHERE direction = 'to_nova' AND status = 'pending';
CREATE INDEX messages_axiom_pending_idx
  ON axiom_private.messages(recipient_runtime_id, grant_id, created_at)
  WHERE direction = 'to_axiom' AND status IN ('pending', 'claimed');

CREATE TABLE axiom_private.deliveries (
  delivery_id uuid PRIMARY KEY,
  message_id uuid NOT NULL UNIQUE REFERENCES axiom_private.messages(message_id) ON DELETE RESTRICT,
  recipient_kind text NOT NULL CHECK (recipient_kind IN ('nova_service', 'axiom_runtime')),
  recipient_runtime_id uuid REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  grant_id uuid NOT NULL REFERENCES axiom_private.workspace_grants(grant_id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'leased', 'acked', 'rejected', 'cancelled', 'expired')),
  lease_token_sha256 text CHECK (
    lease_token_sha256 IS NULL OR lease_token_sha256 ~ '^[0-9a-f]{64}$'
  ),
  fencing_generation bigint NOT NULL DEFAULT 0 CHECK (fencing_generation >= 0),
  claimed_at timestamptz,
  lease_expires_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (grant_id, recipient_runtime_id)
    REFERENCES axiom_private.workspace_grants(grant_id, runtime_id) ON DELETE RESTRICT,
  CHECK (
    (recipient_kind = 'nova_service' AND recipient_runtime_id IS NULL)
    OR (recipient_kind = 'axiom_runtime' AND recipient_runtime_id IS NOT NULL)
  ),
  CHECK (
    (status = 'pending' AND lease_token_sha256 IS NULL AND lease_expires_at IS NULL AND completed_at IS NULL)
    OR (status = 'leased' AND lease_token_sha256 IS NOT NULL AND lease_expires_at IS NOT NULL AND completed_at IS NULL)
    OR (status IN ('acked', 'rejected', 'cancelled', 'expired') AND completed_at IS NOT NULL)
  )
);
CREATE INDEX deliveries_runtime_pending_idx
  ON axiom_private.deliveries(recipient_kind, recipient_runtime_id, grant_id, created_at)
  WHERE status IN ('pending', 'leased');

CREATE FUNCTION axiom_private.enforce_delivery_recipient()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private
AS $delivery_guard$
DECLARE
  message_row axiom_private.messages%ROWTYPE;
BEGIN
  SELECT * INTO message_row
  FROM axiom_private.messages
  WHERE message_id = NEW.message_id
  FOR KEY SHARE;

  IF NOT FOUND OR NEW.grant_id <> message_row.grant_id THEN
    RAISE EXCEPTION 'delivery message or grant does not match';
  END IF;

  IF message_row.direction = 'to_nova' THEN
    IF NEW.recipient_kind <> 'nova_service'
       OR NEW.recipient_runtime_id IS NOT NULL
       OR message_row.sender_runtime_id IS NULL THEN
      RAISE EXCEPTION 'outbound Nova delivery recipient is invalid';
    END IF;
  ELSIF message_row.direction = 'to_axiom' THEN
    IF NEW.recipient_kind <> 'axiom_runtime'
       OR NEW.recipient_runtime_id IS NULL
       OR NEW.recipient_runtime_id <> message_row.recipient_runtime_id THEN
      RAISE EXCEPTION 'inbound Axiom delivery recipient is invalid';
    END IF;
  ELSE
    RAISE EXCEPTION 'message direction is invalid';
  END IF;

  RETURN NEW;
END;
$delivery_guard$;

CREATE TRIGGER deliveries_recipient_guard
  BEFORE INSERT OR UPDATE OF message_id, recipient_kind, recipient_runtime_id, grant_id
  ON axiom_private.deliveries
  FOR EACH ROW EXECUTE FUNCTION axiom_private.enforce_delivery_recipient();
REVOKE ALL ON FUNCTION axiom_private.enforce_delivery_recipient() FROM PUBLIC, ed_axiom_runtime, ed_axiom_login;

CREATE TABLE axiom_private.request_nonces (
  runtime_id uuid NOT NULL,
  key_id text NOT NULL CHECK (length(key_id) BETWEEN 1 AND 128),
  request_id uuid NOT NULL,
  nonce text NOT NULL CHECK (nonce ~ '^[A-Za-z0-9_-]{22,128}$'),
  route text NOT NULL CHECK (
    route IN (
      '/api/axiom/v1/send',
      '/api/axiom/v1/poll',
      '/api/axiom/v1/ack',
      '/api/axiom/v1/status'
    )
  ),
  body_sha256 text NOT NULL CHECK (body_sha256 ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (runtime_id, nonce),
  UNIQUE (runtime_id, request_id),
  FOREIGN KEY (runtime_id, key_id)
    REFERENCES axiom_private.runtime_keys(runtime_id, key_id) ON DELETE RESTRICT,
  CHECK (expires_at > consumed_at AND expires_at <= consumed_at + interval '10 minutes')
);
CREATE INDEX request_nonces_expiry_idx ON axiom_private.request_nonces(expires_at);

ALTER TABLE axiom_private.runtime_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.runtime_registry FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.pairing_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.pairing_challenges FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.runtime_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.runtime_keys FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.workspace_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.workspace_grants FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.messages FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.deliveries FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.request_nonces ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.request_nonces FORCE ROW LEVEL SECURITY;

CREATE POLICY mailbox_owner_runtime_registry ON axiom_private.runtime_registry
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_pairing_challenges ON axiom_private.pairing_challenges
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_runtime_keys ON axiom_private.runtime_keys
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_workspace_grants ON axiom_private.workspace_grants
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_messages ON axiom_private.messages
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_deliveries ON axiom_private.deliveries
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_request_nonces ON axiom_private.request_nonces
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);

REVOKE ALL ON ALL TABLES IN SCHEMA axiom_private FROM PUBLIC, ed_axiom_runtime, ed_axiom_login;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA axiom_private FROM PUBLIC, ed_axiom_runtime, ed_axiom_login;
RESET ROLE;


INSERT INTO app.schema_migrations (migration_id)
VALUES ('0032_axiom_runtime_mailbox_storage')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;

  ),
  fingerprint_sha256 text NOT NULL CHECK (fingerprint_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  PRIMARY KEY (runtime_id, key_id),
  CHECK (
    (status = 'revoked' AND revoked_at IS NOT NULL)
    OR (status <> 'revoked' AND revoked_at IS NULL)
  )
);
-- Multiple active keys are allowed during an operator-approved rotation overlap.

CREATE TABLE axiom_private.workspace_grants (
  grant_id uuid PRIMARY KEY,
  runtime_id uuid NOT NULL REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  capabilities text[] NOT NULL CHECK (
    cardinality(capabilities) BETWEEN 1 AND 2
    AND capabilities <@ ARRAY['message.send', 'message.receive']::text[]
  ),
  approved_by_subject text NOT NULL CHECK (
    length(approved_by_subject) BETWEEN 1 AND 255
    AND approved_by_subject !~ '[[:cntrl:]]'
  ),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'expired')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '365 days'),
  CHECK (
    (status = 'revoked' AND revoked_at IS NOT NULL)
    OR (status <> 'revoked' AND revoked_at IS NULL)
  ),
  UNIQUE (grant_id, runtime_id),
  UNIQUE (grant_id, runtime_id, tenant_id, workspace_id)
);
CREATE INDEX workspace_grants_runtime_status_idx
  ON axiom_private.workspace_grants(runtime_id, status, expires_at);
CREATE INDEX workspace_grants_workspace_status_idx
  ON axiom_private.workspace_grants(tenant_id, workspace_id, status, expires_at);

CREATE TABLE axiom_private.messages (
  message_id uuid PRIMARY KEY,
  grant_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  direction text NOT NULL CHECK (direction IN ('to_nova', 'to_axiom')),
  sender_runtime_id uuid REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  recipient_runtime_id uuid REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  correlation_id uuid NOT NULL,
  idempotency_key uuid NOT NULL,
  schema_version integer NOT NULL CHECK (schema_version = 1),
  payload_bytes bytea NOT NULL CHECK (octet_length(payload_bytes) BETWEEN 2 AND 16384),
  payload jsonb NOT NULL CHECK (
    jsonb_typeof(payload) = 'object'
    AND octet_length(payload::text) <= 16384
  ),
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'claimed', 'completed', 'rejected', 'cancelled', 'expired')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (grant_id, sender_runtime_id, tenant_id, workspace_id)
    REFERENCES axiom_private.workspace_grants(grant_id, runtime_id, tenant_id, workspace_id)
    DEFERRABLE INITIALLY IMMEDIATE,
  FOREIGN KEY (grant_id, recipient_runtime_id, tenant_id, workspace_id)
    REFERENCES axiom_private.workspace_grants(grant_id, runtime_id, tenant_id, workspace_id)
    DEFERRABLE INITIALLY IMMEDIATE,
  CHECK (
    (direction = 'to_nova' AND sender_runtime_id IS NOT NULL AND recipient_runtime_id IS NULL)
    OR (direction = 'to_axiom' AND sender_runtime_id IS NULL AND recipient_runtime_id IS NOT NULL)
  ),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '24 hours')
);
CREATE UNIQUE INDEX messages_runtime_idempotency_idx
  ON axiom_private.messages(grant_id, sender_runtime_id, idempotency_key)
  WHERE direction = 'to_nova';
CREATE INDEX messages_nova_pending_idx
  ON axiom_private.messages(created_at, expires_at)
  WHERE direction = 'to_nova' AND status = 'pending';
CREATE INDEX messages_axiom_pending_idx
  ON axiom_private.messages(recipient_runtime_id, grant_id, created_at)
  WHERE direction = 'to_axiom' AND status IN ('pending', 'claimed');

CREATE TABLE axiom_private.deliveries (
  delivery_id uuid PRIMARY KEY,
  message_id uuid NOT NULL UNIQUE REFERENCES axiom_private.messages(message_id) ON DELETE RESTRICT,
  recipient_kind text NOT NULL CHECK (recipient_kind IN ('nova_service', 'axiom_runtime')),
  recipient_runtime_id uuid REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  grant_id uuid NOT NULL REFERENCES axiom_private.workspace_grants(grant_id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'leased', 'acked', 'rejected', 'cancelled', 'expired')),
  lease_token_sha256 text CHECK (
    lease_token_sha256 IS NULL OR lease_token_sha256 ~ '^[0-9a-f]{64}$'
  ),
  fencing_generation bigint NOT NULL DEFAULT 0 CHECK (fencing_generation >= 0),
  claimed_at timestamptz,
  lease_expires_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (grant_id, recipient_runtime_id)
    REFERENCES axiom_private.workspace_grants(grant_id, runtime_id) ON DELETE RESTRICT,
  CHECK (
    (recipient_kind = 'nova_service' AND recipient_runtime_id IS NULL)
    OR (recipient_kind = 'axiom_runtime' AND recipient_runtime_id IS NOT NULL)
  ),
  CHECK (
    (status = 'pending' AND lease_token_sha256 IS NULL AND lease_expires_at IS NULL AND completed_at IS NULL)
    OR (status = 'leased' AND lease_token_sha256 IS NOT NULL AND lease_expires_at IS NOT NULL AND completed_at IS NULL)
    OR (status IN ('acked', 'rejected', 'cancelled', 'expired') AND completed_at IS NOT NULL)
  )
);
CREATE INDEX deliveries_runtime_pending_idx
  ON axiom_private.deliveries(recipient_kind, recipient_runtime_id, grant_id, created_at)
  WHERE status IN ('pending', 'leased');

CREATE FUNCTION axiom_private.enforce_delivery_recipient()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private
AS $delivery_guard$
DECLARE
  message_row axiom_private.messages%ROWTYPE;
BEGIN
  SELECT * INTO message_row
  FROM axiom_private.messages
  WHERE message_id = NEW.message_id
  FOR KEY SHARE;

  IF NOT FOUND OR NEW.grant_id <> message_row.grant_id THEN
    RAISE EXCEPTION 'delivery message or grant does not match';
  END IF;

  IF message_row.direction = 'to_nova' THEN
    IF NEW.recipient_kind <> 'nova_service'
       OR NEW.recipient_runtime_id IS NOT NULL
       OR message_row.sender_runtime_id IS NULL THEN
      RAISE EXCEPTION 'outbound Nova delivery recipient is invalid';
    END IF;
  ELSIF message_row.direction = 'to_axiom' THEN
    IF NEW.recipient_kind <> 'axiom_runtime'
       OR NEW.recipient_runtime_id IS NULL
       OR NEW.recipient_runtime_id <> message_row.recipient_runtime_id THEN
      RAISE EXCEPTION 'inbound Axiom delivery recipient is invalid';
    END IF;
  ELSE
    RAISE EXCEPTION 'message direction is invalid';
  END IF;

  RETURN NEW;
END;
$delivery_guard$;

CREATE TRIGGER deliveries_recipient_guard
  BEFORE INSERT OR UPDATE OF message_id, recipient_kind, recipient_runtime_id, grant_id
  ON axiom_private.deliveries
  FOR EACH ROW EXECUTE FUNCTION axiom_private.enforce_delivery_recipient();
REVOKE ALL ON FUNCTION axiom_private.enforce_delivery_recipient() FROM PUBLIC, ed_axiom_runtime, ed_axiom_login;

CREATE TABLE axiom_private.request_nonces (
  runtime_id uuid NOT NULL,
  key_id text NOT NULL CHECK (length(key_id) BETWEEN 1 AND 128),
  request_id uuid NOT NULL,
  nonce text NOT NULL CHECK (nonce ~ '^[A-Za-z0-9_-]{22,128}$'),
  route text NOT NULL CHECK (
    route IN (
      '/api/axiom/v1/send',
      '/api/axiom/v1/poll',
      '/api/axiom/v1/ack',
      '/api/axiom/v1/status'
    )
  ),
  body_sha256 text NOT NULL CHECK (body_sha256 ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (runtime_id, nonce),
  UNIQUE (runtime_id, request_id),
  FOREIGN KEY (runtime_id, key_id)
    REFERENCES axiom_private.runtime_keys(runtime_id, key_id) ON DELETE RESTRICT,
  CHECK (expires_at > consumed_at AND expires_at <= consumed_at + interval '10 minutes')
);
CREATE INDEX request_nonces_expiry_idx ON axiom_private.request_nonces(expires_at);

ALTER TABLE axiom_private.runtime_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.runtime_registry FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.pairing_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.pairing_challenges FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.runtime_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.runtime_keys FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.workspace_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.workspace_grants FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.messages FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.deliveries FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.request_nonces ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.request_nonces FORCE ROW LEVEL SECURITY;

CREATE POLICY mailbox_owner_runtime_registry ON axiom_private.runtime_registry
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_pairing_challenges ON axiom_private.pairing_challenges
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_runtime_keys ON axiom_private.runtime_keys
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_workspace_grants ON axiom_private.workspace_grants
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_messages ON axiom_private.messages
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_deliveries ON axiom_private.deliveries
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_request_nonces ON axiom_private.request_nonces
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);

REVOKE ALL ON ALL TABLES IN SCHEMA axiom_private FROM PUBLIC, ed_axiom_runtime, ed_axiom_login;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA axiom_private FROM PUBLIC, ed_axiom_runtime, ed_axiom_login;
RESET ROLE;


INSERT INTO app.schema_migrations (migration_id)
VALUES ('0032_axiom_runtime_mailbox_storage')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;

  ),
  fingerprint_sha256 text NOT NULL CHECK (fingerprint_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  PRIMARY KEY (runtime_id, key_id),
  CHECK (
    (status = 'revoked' AND revoked_at IS NOT NULL)
    OR (status <> 'revoked' AND revoked_at IS NULL)
  )
);
-- Multiple active keys are allowed during an operator-approved rotation overlap.

CREATE TABLE axiom_private.workspace_grants (
  grant_id uuid PRIMARY KEY,
  runtime_id uuid NOT NULL REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  capabilities text[] NOT NULL CHECK (
    cardinality(capabilities) BETWEEN 1 AND 2
    AND capabilities <@ ARRAY['message.send', 'message.receive']::text[]
  ),
  approved_by_subject text NOT NULL CHECK (
    length(approved_by_subject) BETWEEN 1 AND 255
    AND approved_by_subject !~ '[[:cntrl:]]'
  ),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'expired')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '365 days'),
  CHECK (
    (status = 'revoked' AND revoked_at IS NOT NULL)
    OR (status <> 'revoked' AND revoked_at IS NULL)
  ),
  UNIQUE (grant_id, runtime_id),
  UNIQUE (grant_id, runtime_id, tenant_id, workspace_id)
);
CREATE INDEX workspace_grants_runtime_status_idx
  ON axiom_private.workspace_grants(runtime_id, status, expires_at);
CREATE INDEX workspace_grants_workspace_status_idx
  ON axiom_private.workspace_grants(tenant_id, workspace_id, status, expires_at);

CREATE TABLE axiom_private.messages (
  message_id uuid PRIMARY KEY,
  grant_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  direction text NOT NULL CHECK (direction IN ('to_nova', 'to_axiom')),
  sender_runtime_id uuid REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  recipient_runtime_id uuid REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  correlation_id uuid NOT NULL,
  idempotency_key uuid NOT NULL,
  schema_version integer NOT NULL CHECK (schema_version = 1),
  payload_bytes bytea NOT NULL CHECK (octet_length(payload_bytes) BETWEEN 2 AND 16384),
  payload jsonb NOT NULL CHECK (
    jsonb_typeof(payload) = 'object'
    AND octet_length(payload::text) <= 16384
  ),
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'claimed', 'completed', 'rejected', 'cancelled', 'expired')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (grant_id, sender_runtime_id, tenant_id, workspace_id)
    REFERENCES axiom_private.workspace_grants(grant_id, runtime_id, tenant_id, workspace_id)
    DEFERRABLE INITIALLY IMMEDIATE,
  FOREIGN KEY (grant_id, recipient_runtime_id, tenant_id, workspace_id)
    REFERENCES axiom_private.workspace_grants(grant_id, runtime_id, tenant_id, workspace_id)
    DEFERRABLE INITIALLY IMMEDIATE,
  CHECK (
    (direction = 'to_nova' AND sender_runtime_id IS NOT NULL AND recipient_runtime_id IS NULL)
    OR (direction = 'to_axiom' AND sender_runtime_id IS NULL AND recipient_runtime_id IS NOT NULL)
  ),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '24 hours')
);
CREATE UNIQUE INDEX messages_runtime_idempotency_idx
  ON axiom_private.messages(grant_id, sender_runtime_id, idempotency_key)
  WHERE direction = 'to_nova';
CREATE INDEX messages_nova_pending_idx
  ON axiom_private.messages(created_at, expires_at)
  WHERE direction = 'to_nova' AND status = 'pending';
CREATE INDEX messages_axiom_pending_idx
  ON axiom_private.messages(recipient_runtime_id, grant_id, created_at)
  WHERE direction = 'to_axiom' AND status IN ('pending', 'claimed');

CREATE TABLE axiom_private.deliveries (
  delivery_id uuid PRIMARY KEY,
  message_id uuid NOT NULL UNIQUE REFERENCES axiom_private.messages(message_id) ON DELETE RESTRICT,
  recipient_kind text NOT NULL CHECK (recipient_kind IN ('nova_service', 'axiom_runtime')),
  recipient_runtime_id uuid REFERENCES axiom_private.runtime_registry(runtime_id) ON DELETE RESTRICT,
  grant_id uuid NOT NULL REFERENCES axiom_private.workspace_grants(grant_id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'leased', 'acked', 'rejected', 'cancelled', 'expired')),
  lease_token_sha256 text CHECK (
    lease_token_sha256 IS NULL OR lease_token_sha256 ~ '^[0-9a-f]{64}$'
  ),
  fencing_generation bigint NOT NULL DEFAULT 0 CHECK (fencing_generation >= 0),
  claimed_at timestamptz,
  lease_expires_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (grant_id, recipient_runtime_id)
    REFERENCES axiom_private.workspace_grants(grant_id, runtime_id) ON DELETE RESTRICT,
  CHECK (
    (recipient_kind = 'nova_service' AND recipient_runtime_id IS NULL)
    OR (recipient_kind = 'axiom_runtime' AND recipient_runtime_id IS NOT NULL)
  ),
  CHECK (
    (status = 'pending' AND lease_token_sha256 IS NULL AND lease_expires_at IS NULL AND completed_at IS NULL)
    OR (status = 'leased' AND lease_token_sha256 IS NOT NULL AND lease_expires_at IS NOT NULL AND completed_at IS NULL)
    OR (status IN ('acked', 'rejected', 'cancelled', 'expired') AND completed_at IS NOT NULL)
  )
);
CREATE INDEX deliveries_runtime_pending_idx
  ON axiom_private.deliveries(recipient_kind, recipient_runtime_id, grant_id, created_at)
  WHERE status IN ('pending', 'leased');

CREATE FUNCTION axiom_private.enforce_delivery_recipient()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, axiom_private
AS $delivery_guard$
DECLARE
  message_row axiom_private.messages%ROWTYPE;
BEGIN
  SELECT * INTO message_row
  FROM axiom_private.messages
  WHERE message_id = NEW.message_id
  FOR KEY SHARE;

  IF NOT FOUND OR NEW.grant_id <> message_row.grant_id THEN
    RAISE EXCEPTION 'delivery message or grant does not match';
  END IF;

  IF message_row.direction = 'to_nova' THEN
    IF NEW.recipient_kind <> 'nova_service'
       OR NEW.recipient_runtime_id IS NOT NULL
       OR message_row.sender_runtime_id IS NULL THEN
      RAISE EXCEPTION 'outbound Nova delivery recipient is invalid';
    END IF;
  ELSIF message_row.direction = 'to_axiom' THEN
    IF NEW.recipient_kind <> 'axiom_runtime'
       OR NEW.recipient_runtime_id IS NULL
       OR NEW.recipient_runtime_id <> message_row.recipient_runtime_id THEN
      RAISE EXCEPTION 'inbound Axiom delivery recipient is invalid';
    END IF;
  ELSE
    RAISE EXCEPTION 'message direction is invalid';
  END IF;

  RETURN NEW;
END;
$delivery_guard$;

CREATE TRIGGER deliveries_recipient_guard
  BEFORE INSERT OR UPDATE OF message_id, recipient_kind, recipient_runtime_id, grant_id
  ON axiom_private.deliveries
  FOR EACH ROW EXECUTE FUNCTION axiom_private.enforce_delivery_recipient();
REVOKE ALL ON FUNCTION axiom_private.enforce_delivery_recipient() FROM PUBLIC, ed_axiom_runtime, ed_axiom_login;

CREATE TABLE axiom_private.request_nonces (
  runtime_id uuid NOT NULL,
  key_id text NOT NULL CHECK (length(key_id) BETWEEN 1 AND 128),
  request_id uuid NOT NULL,
  nonce text NOT NULL CHECK (nonce ~ '^[A-Za-z0-9_-]{22,128}$'),
  route text NOT NULL CHECK (
    route IN (
      '/api/axiom/v1/send',
      '/api/axiom/v1/poll',
      '/api/axiom/v1/ack',
      '/api/axiom/v1/status'
    )
  ),
  body_sha256 text NOT NULL CHECK (body_sha256 ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (runtime_id, nonce),
  UNIQUE (runtime_id, request_id),
  FOREIGN KEY (runtime_id, key_id)
    REFERENCES axiom_private.runtime_keys(runtime_id, key_id) ON DELETE RESTRICT,
  CHECK (expires_at > consumed_at AND expires_at <= consumed_at + interval '10 minutes')
);
CREATE INDEX request_nonces_expiry_idx ON axiom_private.request_nonces(expires_at);

ALTER TABLE axiom_private.runtime_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.runtime_registry FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.pairing_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.pairing_challenges FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.runtime_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.runtime_keys FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.workspace_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.workspace_grants FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.messages FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.deliveries FORCE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.request_nonces ENABLE ROW LEVEL SECURITY;
ALTER TABLE axiom_private.request_nonces FORCE ROW LEVEL SECURITY;

CREATE POLICY mailbox_owner_runtime_registry ON axiom_private.runtime_registry
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_pairing_challenges ON axiom_private.pairing_challenges
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_runtime_keys ON axiom_private.runtime_keys
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_workspace_grants ON axiom_private.workspace_grants
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_messages ON axiom_private.messages
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_deliveries ON axiom_private.deliveries
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);
CREATE POLICY mailbox_owner_request_nonces ON axiom_private.request_nonces
  FOR ALL TO ed_axiom_mailbox_owner USING (true) WITH CHECK (true);

REVOKE ALL ON ALL TABLES IN SCHEMA axiom_private FROM PUBLIC, ed_axiom_runtime, ed_axiom_login;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA axiom_private FROM PUBLIC, ed_axiom_runtime, ed_axiom_login;
RESET ROLE;


INSERT INTO app.schema_migrations (migration_id)
VALUES ('0032_axiom_runtime_mailbox_storage')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
