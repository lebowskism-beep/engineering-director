-- Binary-safe, replayable output ledger for durable Sprites exec sessions.
-- Command text, environment values, stdin, credentials, and customer files are
-- deliberately excluded. Output bytes are isolated from process metadata.

BEGIN;

CREATE TABLE IF NOT EXISTS app.sprites_exec_output_chunks (
  tenant_id uuid NOT NULL,
  eve_session_id text NOT NULL
    CHECK (length(eve_session_id) BETWEEN 1 AND 255),
  provider_process_id uuid NOT NULL,
  chunk_sequence bigint NOT NULL CHECK (chunk_sequence >= 0),
  start_offset bigint NOT NULL CHECK (start_offset >= 0),
  end_offset bigint NOT NULL CHECK (end_offset > start_offset),
  channel text NOT NULL CHECK (channel IN ('stdout', 'stderr')),
  chunk_bytes bytea NOT NULL
    CHECK (octet_length(chunk_bytes) BETWEEN 1 AND 65536),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, eve_session_id, provider_process_id, chunk_sequence),
  UNIQUE (tenant_id, eve_session_id, provider_process_id, start_offset),
  FOREIGN KEY (tenant_id, eve_session_id, provider_process_id)
    REFERENCES app.sprites_exec_processes
      (tenant_id, eve_session_id, provider_process_id)
    ON DELETE RESTRICT,
  CHECK (end_offset - start_offset = octet_length(chunk_bytes))
);

CREATE INDEX IF NOT EXISTS sprites_exec_output_chunks_replay_idx
  ON app.sprites_exec_output_chunks
    (tenant_id, eve_session_id, provider_process_id, start_offset);

CREATE INDEX IF NOT EXISTS sprites_exec_output_chunks_retention_idx
  ON app.sprites_exec_output_chunks (created_at);

COMMENT ON TABLE app.sprites_exec_output_chunks IS
  'Binary-safe stdout/stderr replay ledger. Each chunk has a monotonic per-process sequence and contiguous combined byte offsets. Application code must append a chunk and advance the process output offset in one transaction under the active attachment lease.';

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0005_sprites_exec_output_ledger')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
