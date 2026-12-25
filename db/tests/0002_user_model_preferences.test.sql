-- Integration contract for 0002_user_model_preferences.sql.
-- Runs inside an isolated CI database and rolls back all fixtures.

BEGIN;

INSERT INTO app.user_preferences (user_subject, model_id) VALUES
  ('model-preference-user-a', 'openai/gpt-5.4-mini'),
  ('model-preference-user-b', 'anthropic/claude-sonnet-5.5');

UPDATE app.user_preferences
SET model_id = 'openai/gpt-5.5', updated_at = now()
WHERE user_subject = 'model-preference-user-a';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM app.schema_migrations
    WHERE migration_id = '0002_user_model_preferences'
  ) THEN
    RAISE EXCEPTION 'migration 0002 was not recorded atomically';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM app.user_preferences
    WHERE user_subject = 'model-preference-user-a'
      AND model_id = 'openai/gpt-5.5'
  ) THEN
    RAISE EXCEPTION 'valid model preference update was not persisted';
  END IF;

  BEGIN
    INSERT INTO app.user_preferences (user_subject, model_id)
    VALUES ('model-preference-user-invalid', 'provider/unreviewed-model');
    RAISE EXCEPTION 'unreviewed model identifier unexpectedly accepted';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO app.user_preferences (user_subject, model_id)
    VALUES ('model-preference-user-a', 'openai/gpt-5.4-mini');
    RAISE EXCEPTION 'duplicate per-user preference unexpectedly accepted';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
END $$;

ROLLBACK;
