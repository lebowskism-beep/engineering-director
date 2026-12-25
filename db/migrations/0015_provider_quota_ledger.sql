-- Provider-neutral, organization-wide free-tier quota and request checkpoint ledger.
-- Every outbound provider call reserves before network I/O. Ambiguous/submitted
-- requests remain charged; duplicate task-step idempotency keys cannot be retried.

BEGIN;

CREATE TABLE IF NOT EXISTS app.provider_quota_reservations (
  id uuid PRIMARY KEY,
  provider_id text NOT NULL CHECK (provider_id IN ('groq', 'gemini', 'nvidia-nim', 'cloudflare')),
  model_id text NOT NULL,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 32 AND 128),
  estimated_tokens integer NOT NULL DEFAULT 0 CHECK (estimated_tokens >= 0),
  estimated_neurons integer NOT NULL DEFAULT 0 CHECK (estimated_neurons >= 0),
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'submitted', 'response_received', 'ambiguous')),
  provider_request_id text,
  actual_tokens integer CHECK (actual_tokens IS NULL OR actual_tokens >= 0),
  actual_neurons integer CHECK (actual_neurons IS NULL OR actual_neurons >= 0),
  reserved_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_id, model_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS provider_quota_reservations_window_idx
  ON app.provider_quota_reservations (provider_id, model_id, reserved_at);

CREATE INDEX IF NOT EXISTS provider_quota_reservations_provider_window_idx
  ON app.provider_quota_reservations (provider_id, reserved_at);

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0015_provider_quota_ledger')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
