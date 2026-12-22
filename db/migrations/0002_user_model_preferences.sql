-- Per-user model preference for the Engineering Director agent.
-- Model IDs are restricted to the reviewed AI Gateway catalog allowlist.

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
