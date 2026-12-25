-- Durable, tenant-scoped intent to terminate remote Sprites exec sessions.
-- The intent is committed with the local terminal transition and can be retried
-- independently after worker crashes or provider/network failures.

BEGIN;

CREATE TABLE app.sprites_exec_termination_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  process_id uuid NOT NULL,
  eve_session_id text NOT NULL CHECK (length(eve_session_id) BETWEEN 1 AND 255),
  provider_process_id uuid NOT NULL,
  sprite_name text NOT NULL CHECK (sprite_name ~ '^ed-[0-9a-f]{40}$'),
  exec_session_id text NOT NULL CHECK (length(exec_session_id) BETWEEN 1 AND 255),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'leased', 'resolved')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_owner text CHECK (lease_owner IS NULL OR length(lease_owner) BETWEEN 1 AND 255),
  lease_token uuid,
  lease_expires_at timestamptz,
  last_error text CHECK (last_error IS NULL OR length(last_error) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  UNIQUE (tenant_id, process_id),
  FOREIGN KEY (tenant_id, process_id)
    REFERENCES app.sprites_exec_processes (tenant_id, id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, eve_session_id, provider_process_id)
    REFERENCES app.sprites_exec_processes (tenant_id, eve_session_id, provider_process_id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, exec_session_id)
    REFERENCES app.sprites_exec_processes (tenant_id, exec_session_id)
    ON DELETE RESTRICT,
  CHECK (
    (status = 'leased' AND lease_owner IS NOT NULL AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR
    (status <> 'leased' AND lease_owner IS NULL AND lease_token IS NULL AND lease_expires_at IS NULL)
  ),
  CHECK ((status = 'resolved') = (resolved_at IS NOT NULL))
);

CREATE INDEX sprites_exec_termination_pending_idx
  ON app.sprites_exec_termination_outbox (next_attempt_at, created_at)
  WHERE status = 'pending';

CREATE INDEX sprites_exec_termination_expired_lease_idx
  ON app.sprites_exec_termination_outbox (lease_expires_at, created_at)
  WHERE status = 'leased';

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0009_sprites_exec_termination_outbox')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
