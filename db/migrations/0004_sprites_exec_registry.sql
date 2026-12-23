-- Shared durable coordination records for Sprites 2 exec sessions.
-- This table stores process metadata only. It never stores command text,
-- environment values, output bytes, credentials, or customer file contents.

BEGIN;

CREATE TABLE IF NOT EXISTS app.sprites_exec_processes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  eve_session_id text NOT NULL
    CHECK (length(eve_session_id) BETWEEN 1 AND 255),
  provider_process_id uuid NOT NULL,
  sprite_id text NOT NULL CHECK (length(sprite_id) BETWEEN 1 AND 255),
  sprite_name text NOT NULL CHECK (sprite_name ~ '^ed-[0-9a-f]{40}$'),
  external_group_id text NOT NULL
    CHECK (length(external_group_id) BETWEEN 1 AND 128),
  exec_session_id text
    CHECK (exec_session_id IS NULL OR length(exec_session_id) BETWEEN 1 AND 255),
  lifecycle_state text NOT NULL DEFAULT 'starting'
    CHECK (lifecycle_state IN ('starting', 'running', 'exited', 'cancelled', 'lost', 'failed')),
  output_offset bigint NOT NULL DEFAULT 0 CHECK (output_offset >= 0),
  version bigint NOT NULL DEFAULT 0 CHECK (version >= 0),
  attach_owner text
    CHECK (attach_owner IS NULL OR length(attach_owner) BETWEEN 1 AND 255),
  attach_lease_expires_at timestamptz,
  last_attached_at timestamptz,
  last_output_at timestamptz,
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  exit_code integer CHECK (exit_code IS NULL OR exit_code BETWEEN 0 AND 255),
  error_code text CHECK (error_code IS NULL OR length(error_code) BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, eve_session_id, provider_process_id),
  UNIQUE (tenant_id, exec_session_id),
  FOREIGN KEY (tenant_id, eve_session_id)
    REFERENCES app.agent_sessions (tenant_id, eve_session_id)
    ON DELETE RESTRICT,
  CHECK ((attach_owner IS NULL) = (attach_lease_expires_at IS NULL)),
  CHECK (
    (lifecycle_state IN ('starting', 'running') AND completed_at IS NULL)
    OR
    (lifecycle_state IN ('exited', 'cancelled', 'lost', 'failed') AND completed_at IS NOT NULL)
  ),
  CHECK (lifecycle_state NOT IN ('running', 'exited') OR exec_session_id IS NOT NULL),
  CHECK (
    (lifecycle_state = 'exited' AND exit_code IS NOT NULL)
    OR
    (lifecycle_state <> 'exited' AND exit_code IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS sprites_exec_processes_session_idx
  ON app.sprites_exec_processes (tenant_id, eve_session_id, created_at DESC);

CREATE INDEX IF NOT EXISTS sprites_exec_processes_recovery_idx
  ON app.sprites_exec_processes (lifecycle_state, attach_lease_expires_at, updated_at)
  WHERE lifecycle_state IN ('starting', 'running');

CREATE INDEX IF NOT EXISTS sprites_exec_processes_sprite_idx
  ON app.sprites_exec_processes (tenant_id, sprite_id, lifecycle_state);

COMMENT ON TABLE app.sprites_exec_processes IS
  'Tenant-scoped metadata for recoverable Sprites exec processes. Output offsets and attach leases are advanced through atomic versioned updates; process output and customer data are never stored here.';

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0004_sprites_exec_registry')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
