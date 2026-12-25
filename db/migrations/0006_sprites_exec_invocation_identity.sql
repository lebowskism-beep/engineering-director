-- Bind one Eve tool invocation to one immutable Sprites process identity.
-- The payload digest prevents a replayed call ID from silently changing commands.

BEGIN;

ALTER TABLE app.sprites_exec_processes
  ADD COLUMN eve_call_id text,
  ADD COLUMN payload_hash text,
  ADD CONSTRAINT sprites_exec_processes_call_identity_pair_check
    CHECK ((eve_call_id IS NULL) = (payload_hash IS NULL)),
  ADD CONSTRAINT sprites_exec_processes_call_id_check
    CHECK (eve_call_id IS NULL OR length(eve_call_id) BETWEEN 1 AND 255),
  ADD CONSTRAINT sprites_exec_processes_payload_hash_check
    CHECK (payload_hash IS NULL OR payload_hash ~ '^[0-9a-f]{64}$');

CREATE UNIQUE INDEX sprites_exec_processes_eve_call_uq
  ON app.sprites_exec_processes (tenant_id, eve_session_id, eve_call_id)
  WHERE eve_call_id IS NOT NULL;

COMMENT ON COLUMN app.sprites_exec_processes.eve_call_id IS
  'Stable Eve tool invocation ID. Scoped to tenant and Eve session; null for legacy generic sandbox operations.';
COMMENT ON COLUMN app.sprites_exec_processes.payload_hash IS
  'SHA-256 digest of canonical command input. Raw command text and environment values are never stored.';

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0006_sprites_exec_invocation_identity')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
