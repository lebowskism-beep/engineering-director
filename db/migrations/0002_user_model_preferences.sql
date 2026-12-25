-- Per-user model preference for the Engineering Director agent.
-- Model IDs are restricted to the reviewed AI Gateway catalog allowlist.

BEGIN;

CREATE TABLE app.user_preferences (
  user_subject text PRIMARY KEY
    CHECK (length(user_subject) BETWEEN 1 AND 255),
  model_id text NOT NULL DEFAULT 'openai/gpt-5.4-mini'
    CHECK (model_id IN ('openai/gpt-5.4-mini', 'openai/gpt-5.5', 'anthropic/claude-sonnet-5.5')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE app.user_preferences IS
  'Per-user Engineering Director preferences; identity is derived from Neon Managed Better Auth.';

-- Record the migration in the same transaction as its schema changes. If the
-- runner stops after COMMIT but before checksum persistence, it can safely
-- adopt this exact migration record and backfill the checksum on retry.
INSERT INTO app.schema_migrations (migration_id)
VALUES ('0002_user_model_preferences')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
