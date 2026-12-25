-- Enforce a hard combined stdout/stderr cap for each durable process.
-- The application repository applies the same cap before updating the offset.

BEGIN;

ALTER TABLE app.sprites_exec_output_chunks
  ADD CONSTRAINT sprites_exec_output_chunks_process_quota_check
  CHECK (end_offset <= 16777216);

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0007_sprites_exec_output_quota')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
