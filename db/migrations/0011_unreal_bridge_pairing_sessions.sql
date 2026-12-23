-- Short-lived, single-use pairing sessions for trusted local Unreal companions.
BEGIN;

CREATE TABLE app.unreal_bridge_pairing_sessions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  user_subject text NOT NULL,
  secret_hash bytea NOT NULL CHECK (octet_length(secret_hash) = 32),
  challenge text NOT NULL CHECK (length(challenge) = 43)
    CHECK (challenge ~ '^[A-Za-z0-9_-]{43}$'),
  device_name text NOT NULL CHECK (length(device_name) BETWEEN 1 AND 80),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'consumed', 'locked', 'expired')),
  failed_attempts smallint NOT NULL DEFAULT 0
    CHECK (failed_attempts BETWEEN 0 AND 5),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  FOREIGN KEY (tenant_id, user_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (expires_at > created_at),
  CHECK ((status = 'consumed') = (consumed_at IS NOT NULL)),
  CHECK (status <> 'pending' OR failed_attempts < 5)
);

CREATE INDEX unreal_bridge_pairing_sessions_expiry_idx
  ON app.unreal_bridge_pairing_sessions (expires_at)
  WHERE status = 'pending';

CREATE INDEX unreal_bridge_pairing_sessions_owner_idx
  ON app.unreal_bridge_pairing_sessions (tenant_id, user_subject, created_at DESC);

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0011_unreal_bridge_pairing_sessions')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
