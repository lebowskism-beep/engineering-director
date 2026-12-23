-- Add tenant-wide output accounting and seven-day lazy retention.
-- The quota trigger serializes reservations on one tenant usage row, preventing
-- concurrent workers from exceeding the cap.

BEGIN;

ALTER TABLE app.sprites_exec_output_chunks
  ADD COLUMN expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days');

DROP INDEX IF EXISTS app.sprites_exec_output_chunks_retention_idx;
CREATE INDEX sprites_exec_output_chunks_expiry_idx
  ON app.sprites_exec_output_chunks (tenant_id, expires_at);

CREATE TABLE app.sprites_exec_output_usage (
  tenant_id uuid PRIMARY KEY REFERENCES app.tenants(id) ON DELETE CASCADE,
  bytes_used bigint NOT NULL DEFAULT 0
    CHECK (bytes_used BETWEEN 0 AND 268435456),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO app.sprites_exec_output_usage (tenant_id, bytes_used)
SELECT tenant_id, sum(octet_length(chunk_bytes))::bigint
FROM app.sprites_exec_output_chunks
GROUP BY tenant_id;

CREATE FUNCTION app.prune_expired_sprites_exec_output_chunks(
  p_tenant_id uuid,
  p_limit integer DEFAULT 1000
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
DECLARE
  deleted_rows integer;
BEGIN
  IF p_tenant_id IS NULL OR p_limit IS NULL OR p_limit < 1 OR p_limit > 10000 THEN
    RAISE EXCEPTION 'Invalid Sprites output prune request' USING ERRCODE = '22023';
  END IF;

  WITH expired AS (
    SELECT ctid
    FROM app.sprites_exec_output_chunks
    WHERE tenant_id = p_tenant_id
      AND expires_at <= now()
    ORDER BY expires_at ASC
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  )
  DELETE FROM app.sprites_exec_output_chunks AS chunks
  USING expired
  WHERE chunks.ctid = expired.ctid;

  GET DIAGNOSTICS deleted_rows = ROW_COUNT;
  RETURN deleted_rows;
END;
$$;

REVOKE ALL ON FUNCTION app.prune_expired_sprites_exec_output_chunks(uuid, integer) FROM PUBLIC;

CREATE FUNCTION app.reserve_sprites_exec_output_bytes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
DECLARE
  reserved_bytes bigint;
  deleted_rows integer;
BEGIN
  -- Drain successive bounded batches. A single batch could leave enough expired
  -- chunks behind to cause a false quota rejection for this new output.
  LOOP
    SELECT app.prune_expired_sprites_exec_output_chunks(NEW.tenant_id, 1000)
      INTO deleted_rows;
    EXIT WHEN deleted_rows < 1000;
  END LOOP;

  INSERT INTO app.sprites_exec_output_usage AS usage_row (tenant_id, bytes_used)
  VALUES (NEW.tenant_id, octet_length(NEW.chunk_bytes))
  ON CONFLICT (tenant_id) DO UPDATE
    SET bytes_used = usage_row.bytes_used + EXCLUDED.bytes_used,
        updated_at = now()
    WHERE usage_row.bytes_used + EXCLUDED.bytes_used <= 268435456
  RETURNING bytes_used INTO reserved_bytes;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tenant Sprites output quota exceeded'
      USING ERRCODE = '23514',
            CONSTRAINT = 'sprites_exec_output_tenant_quota';
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION app.release_sprites_exec_output_bytes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
BEGIN
  UPDATE app.sprites_exec_output_usage
  SET bytes_used = GREATEST(0, bytes_used - octet_length(OLD.chunk_bytes)),
      updated_at = now()
  WHERE tenant_id = OLD.tenant_id;
  RETURN OLD;
END;
$$;

CREATE TRIGGER sprites_exec_output_reserve_bytes
  BEFORE INSERT ON app.sprites_exec_output_chunks
  FOR EACH ROW EXECUTE FUNCTION app.reserve_sprites_exec_output_bytes();

CREATE TRIGGER sprites_exec_output_release_bytes
  AFTER DELETE ON app.sprites_exec_output_chunks
  FOR EACH ROW EXECUTE FUNCTION app.release_sprites_exec_output_bytes();

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0008_sprites_exec_tenant_quota_retention')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
