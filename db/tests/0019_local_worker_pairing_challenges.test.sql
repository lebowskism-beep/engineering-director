-- Integration proof for short-lived, one-use worker pairing challenges.
BEGIN;
DO $assert_pairing_challenge_boundary$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'app' AND c.relname = 'local_worker_pairing_challenges'
      AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN
    RAISE EXCEPTION 'worker pairing challenges must enforce row-level security';
  END IF;
  IF has_table_privilege('ed_runtime', 'app.local_worker_pairing_challenges', 'DELETE')
     OR has_table_privilege('ed_runtime', 'app.local_worker_pairing_challenges', 'TRUNCATE')
     OR NOT has_column_privilege('ed_runtime', 'app.local_worker_pairing_challenges', 'consumed_at', 'UPDATE')
     OR has_table_privilege('ed_worker_login', 'app.local_worker_pairing_challenges', 'SELECT')
     OR has_table_privilege('ed_worker_login', 'app.local_worker_pairing_challenges', 'INSERT') THEN
    RAISE EXCEPTION 'pairing challenge privileges exceed the intended runtime boundary';
  END IF;
  IF NOT has_table_privilege('ed_runtime', 'app.local_worker_pairing_challenges', 'SELECT')
     OR NOT has_table_privilege('ed_runtime', 'app.local_worker_pairing_challenges', 'INSERT') THEN
    RAISE EXCEPTION 'runtime pairing challenge privileges are incomplete';
  END IF;
END;
$assert_pairing_challenge_boundary$;
ROLLBACK;
