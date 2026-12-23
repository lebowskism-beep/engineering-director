-- Short-lived, single-use pairing challenges for user-approved local companions.
BEGIN;

CREATE TABLE app.unreal_bridge_pairing_challenges (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  user_subject text NOT NULL,
  challenge_hash text NOT NULL
    CHECK (challenge_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  FOREIGN KEY (tenant_id, user_subject)
    REFERENCES app.tenant_memberships (tenant_id, user_subject) ON DELETE RESTRICT,
  CHECK (expires_at > created_at),
  CHECK (consumed_at IS NULL OR consumed_at >= created_at)
);

CREATE INDEX unreal_bridge_pairing_challenges_active_idx
  ON app.unreal_bridge_pairing_challenges (tenant_id, user_subject, expires_at)
  WHERE consumed_at IS NULL;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0011_unreal_bridge_pairing')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
