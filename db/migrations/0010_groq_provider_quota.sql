-- Durable, organization-wide Groq free-plan request budget.
-- Reservations are recorded before outbound inference; uncertain network outcomes
-- remain charged conservatively so retries cannot silently exceed free quotas.

BEGIN;

CREATE TABLE IF NOT EXISTS app.groq_quota_reservations (
  id uuid PRIMARY KEY,
  request_key uuid NOT NULL UNIQUE,
  model_id text NOT NULL CHECK (model_id IN (
    'openai/gpt-oss-120b',
    'openai/gpt-oss-20b',
    'qwen/qwen3.8-27b'
  )),
  estimated_tokens integer NOT NULL CHECK (estimated_tokens BETWEEN 1 AND 8000),
  reserved_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS groq_quota_reservations_reserved_at_idx
  ON app.groq_quota_reservations (reserved_at);

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0010_groq_provider_quota')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
