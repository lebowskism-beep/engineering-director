-- The provider quota ledger is global by provider/model, but the app runtime
-- can reach it only through narrow SECURITY DEFINER functions. This test runs
-- under the same restricted migration identity used by CI.
BEGIN;

GRANT ed_runtime_login TO CURRENT_USER;

DO $schema$
DECLARE
  table_owner text;
  rls_enabled boolean;
  rls_forced boolean;
  reserve_is_definer boolean;
  reserve_owner text;
BEGIN
  IF to_regclass('app.provider_quota_reservations') IS NULL THEN
    RAISE EXCEPTION 'provider quota reservation ledger table was not created';
  END IF;

  SELECT pg_get_userbyid(c.relowner), c.relrowsecurity, c.relforcerowsecurity
  INTO table_owner, rls_enabled, rls_forced
  FROM pg_class c
  WHERE c.oid = 'app.provider_quota_reservations'::regclass;

  IF table_owner <> 'ed_table_owner' OR NOT rls_enabled OR NOT rls_forced THEN
    RAISE EXCEPTION 'provider quota ledger is not owned and forced behind the application RLS boundary';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'app' AND table_name = 'provider_quota_reservations'
      AND column_name = 'requests_reset_at'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'app' AND table_name = 'provider_quota_reservations'
      AND column_name = 'tokens_reset_at'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'app' AND table_name = 'provider_quota_reservations'
      AND column_name = 'remaining_requests'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'app' AND table_name = 'provider_quota_reservations'
      AND column_name = 'remaining_tokens'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'app' AND table_name = 'provider_quota_reservations'
      AND column_name = 'quota_observed_at'
  ) THEN
    RAISE EXCEPTION 'Groq reset-header checkpoint columns were not created';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'app' AND indexname = 'provider_quota_reservations_window_idx'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'app' AND indexname = 'provider_quota_reservations_provider_window_idx'
  ) THEN
    RAISE EXCEPTION 'provider quota window indexes were not created';
  END IF;

  IF has_table_privilege('ed_runtime_login', 'app.provider_quota_reservations', 'SELECT')
     OR has_table_privilege('ed_runtime_login', 'app.provider_quota_reservations', 'INSERT')
     OR has_table_privilege('ed_runtime_login', 'app.provider_quota_reservations', 'UPDATE') THEN
    RAISE EXCEPTION 'runtime login received direct provider quota table privileges';
  END IF;

  SELECT p.prosecdef, pg_get_userbyid(p.proowner)
  INTO reserve_is_definer, reserve_owner
  FROM pg_proc p
  WHERE p.oid = 'app.reserve_provider_quota(text,text,text,text,integer,integer,integer,integer,integer,integer,integer,text)'::regprocedure;

  IF reserve_is_definer IS NOT TRUE OR reserve_owner <> 'ed_function_owner' THEN
    RAISE EXCEPTION 'provider quota reservation function is not SECURITY DEFINER under ed_function_owner';
  END IF;

  IF has_function_privilege('ed_runtime_login',
      'app.reserve_provider_quota(text,text,text,text,integer,integer,integer,integer,integer,integer,integer,text)',
      'EXECUTE') IS NOT TRUE
     OR has_function_privilege('ed_runtime_login',
      'app.update_provider_quota_reservation(uuid,text,text,timestamp with time zone,timestamp with time zone,integer,integer)',
      'EXECUTE') IS NOT TRUE THEN
    RAISE EXCEPTION 'runtime login cannot execute the provider quota checkpoint functions';
  END IF;
END;
$schema$;

-- The runtime can reserve and advance a request without direct table access.
SET ROLE ed_runtime_login;
DO $reservation$
DECLARE
  request_id uuid;
  updated boolean;
BEGIN
  SELECT request_key INTO request_id
  FROM app.reserve_provider_quota(
    'groq', 'openai/gpt-oss-120b', 'model', repeat('a', 64),
    100, 0, 10, 100, 8000, 200000, NULL, 'provider-header'
  );
  IF request_id IS NULL THEN RAISE EXCEPTION 'Groq quota reservation returned no request ID'; END IF;

  SELECT app.update_provider_quota_reservation(request_id, 'submitted', NULL) INTO updated;
  IF updated IS NOT TRUE THEN RAISE EXCEPTION 'Groq submitted checkpoint was not recorded'; END IF;

  SELECT app.update_provider_quota_reservation(
    request_id, 'response_received', 'ci-provider-request',
    now() + interval '2 hours', now() + interval '30 seconds', 0, 0
  ) INTO updated;
  IF updated IS NOT TRUE THEN RAISE EXCEPTION 'Groq response checkpoint was not recorded'; END IF;

  BEGIN
    PERFORM * FROM app.reserve_provider_quota(
      'groq', 'openai/gpt-oss-120b', 'model', repeat('a', 64),
      100, 0, 10, 100, 8000, 200000, NULL, 'provider-header'
    );
    RAISE EXCEPTION 'duplicate idempotency key was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%already reserved or attempted%' THEN RAISE; END IF;
  END;

  BEGIN
    PERFORM * FROM app.reserve_provider_quota(
      'groq', 'openai/gpt-oss-120b', 'model', repeat('b', 64),
      100, 0, 11, 100, 8000, 200000, NULL, 'provider-header'
    );
    RAISE EXCEPTION 'Groq RPM limit above the reviewed free ceiling was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%Groq quota policy exceeds reviewed free-plan limits%' THEN RAISE; END IF;
  END;
END;
$reservation$;
RESET ROLE;
SET ROLE ed_table_owner;
DO $reset_metadata$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM app.provider_quota_reservations
    WHERE provider_request_id = 'ci-provider-request'
      AND requests_reset_at IS NOT NULL
      AND tokens_reset_at IS NOT NULL
      AND remaining_requests = 0
      AND remaining_tokens = 0
      AND quota_observed_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Groq response reset headers were not persisted';
  END IF;
END;
$reset_metadata$;
RESET ROLE;



SET ROLE ed_runtime_login;
DO $provider_remaining$
BEGIN
  BEGIN
    PERFORM * FROM app.reserve_provider_quota(
      'groq', 'openai/gpt-oss-120b', 'model', repeat('7', 64),
      100, 0, 10, 100, 8000, 200000, NULL, 'provider-header'
    );
    RAISE EXCEPTION 'provider-reported zero remaining quota was ignored';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%free quota exhausted or insufficient%' THEN RAISE; END IF;
  END;
END;
$provider_remaining$;
RESET ROLE;

-- NIM's conservative 400-call ceiling is shared across every enabled model.
SET ROLE ed_table_owner;
INSERT INTO app.provider_quota_reservations (
  id, provider_id, model_id, idempotency_key, estimated_tokens,
  estimated_neurons, status, reserved_at, updated_at
)
SELECT
  gen_random_uuid(), 'nvidia-nim',
  CASE WHEN g % 3 = 0 THEN 'moonshotai/kimi-k3.1-pro'
       WHEN g % 3 = 1 THEN 'z-ai/glm-5.3-flash'
       ELSE 'nvidia/nemotron-3-ultra-550b-a55b' END,
  lpad(to_hex(g), 64, '0'), 1, 0, 'response_received',
  now() - interval '1 hour', now()
FROM generate_series(1, 399) AS g;
RESET ROLE;
SET ROLE ed_runtime_login;
DO $nvidia_provider_scope$
DECLARE
  accepted uuid;
  blocked boolean := false;
BEGIN
  SELECT request_key INTO accepted FROM app.reserve_provider_quota(
    'nvidia-nim', 'moonshotai/kimi-k3.1-pro', 'provider', repeat('1', 64),
    100, 0, 40, 400, NULL, NULL, NULL, 'rolling-24h'
  );
  IF accepted IS NULL THEN RAISE EXCEPTION 'NVIDIA 400th shared-account request was not accepted'; END IF;

  BEGIN
    PERFORM * FROM app.reserve_provider_quota(
      'nvidia-nim', 'nvidia/nemotron-3-ultra-550b-a55b', 'provider', repeat('2', 64),
      100, 0, 40, 400, NULL, NULL, NULL, 'rolling-24h'
    );
    RAISE EXCEPTION 'NVIDIA 401st request across a different model was accepted';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE '%free quota exhausted or insufficient%' THEN
      blocked := true;
    ELSE
      RAISE;
    END IF;
  END;
  IF NOT blocked THEN RAISE EXCEPTION 'NVIDIA provider-wide daily hard stop did not fire'; END IF;
END;
$nvidia_provider_scope$;
RESET ROLE;

-- Groq daily requests and TPM windows use the reset durations returned by
-- response headers. These seeded rows would exhaust rolling-24h/rolling-1m
-- counters, but are outside the provider-reported current windows.
RESET ROLE;
SET ROLE ed_table_owner;
INSERT INTO app.provider_quota_reservations (
  id, provider_id, model_id, idempotency_key, estimated_tokens, estimated_neurons,
  status, requests_reset_at, tokens_reset_at, reserved_at
)
SELECT
  gen_random_uuid(), 'groq', 'qwen/qwen3.8-27b', lpad(to_hex(g), 64, '0'),
  0, 0, 'response_received', now() + interval '2 hours',
  now() + interval '30 seconds', now() - interval '23 hours'
FROM generate_series(1, 100) AS g;
INSERT INTO app.provider_quota_reservations (
  id, provider_id, model_id, idempotency_key, estimated_tokens, estimated_neurons,
  status, requests_reset_at, tokens_reset_at, reserved_at
) VALUES (
  gen_random_uuid(), 'groq', 'qwen/qwen3.8-27b', repeat('9', 64),
  8000, 0, 'response_received', now() + interval '2 hours',
  now() + interval '30 seconds', now() - interval '58 seconds'
);
RESET ROLE;
SET ROLE ed_runtime_login;
DO $header_windows$
BEGIN
  PERFORM * FROM app.reserve_provider_quota(
    'groq', 'qwen/qwen3.8-27b', 'model', repeat('8', 64),
    100, 0, 10, 100, 8000, 200000, NULL, 'provider-header'
  );
END;
$header_windows$;
RESET ROLE;

-- The preceding tests intentionally persisted provider-reported zero remaining
-- budget and seeded header windows. Clear those fixtures before the isolated
-- RPM test so it measures the local per-model ceiling, not earlier scenarios.
SET ROLE ed_table_owner;
DELETE FROM app.provider_quota_reservations WHERE provider_id = 'groq';
RESET ROLE;

-- Ten calls exhaust the per-model RPM budget; the eleventh is blocked before
-- insertion. A different Groq model has an independent budget.
SET ROLE ed_runtime_login;
DO $rpm$
DECLARE
  i integer;
  blocked boolean := false;
BEGIN
  FOR i IN 1..10 LOOP
    PERFORM * FROM app.reserve_provider_quota(
      'groq', 'openai/gpt-oss-120b', 'model', lpad(to_hex(i), 64, '0'),
      100, 0, 10, 100, 8000, 200000, NULL, 'provider-header'
    );
  END LOOP;
  BEGIN
    PERFORM * FROM app.reserve_provider_quota(
      'groq', 'openai/gpt-oss-120b', 'model', repeat('c', 64),
      100, 0, 10, 100, 8000, 200000, NULL, 'provider-header'
    );
    RAISE EXCEPTION 'Groq 11th request exceeded the RPM budget without a hard stop';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE '%free quota exhausted or insufficient%' THEN
      blocked := true;
    ELSE
      RAISE;
    END IF;
  END;
  IF NOT blocked THEN
    RAISE EXCEPTION 'Groq RPM limit did not block the eleventh request';
  END IF;

END;
$rpm$;
RESET ROLE;

-- Clear the first model's test reservations, then prove a second model has
-- its own independent RPM budget using the normal restricted runtime role.
SET ROLE ed_table_owner;
DELETE FROM app.provider_quota_reservations WHERE provider_id = 'groq';
RESET ROLE;
SET ROLE ed_runtime_login;
DO $rpm_model_isolation$
BEGIN
  PERFORM * FROM app.reserve_provider_quota(
    'groq', 'qwen/qwen3.8-27b', 'model', repeat('d', 64),
    100, 0, 10, 100, 8000, 200000, NULL, 'provider-header'
  );
END;
$rpm_model_isolation$;
RESET ROLE;

-- Cloudflare's 10,000-Neuron ceiling is provider-account-wide, not per model.
SET ROLE ed_table_owner;
INSERT INTO app.provider_quota_reservations (
  id, provider_id, model_id, idempotency_key, estimated_tokens, estimated_neurons, status
) VALUES (
  gen_random_uuid(), 'cloudflare', '@cf/test/another-model', repeat('e', 64), 100, 9900, 'ambiguous'
);
RESET ROLE;
SET ROLE ed_runtime_login;
DO $cloudflare$
BEGIN
  BEGIN
    PERFORM * FROM app.reserve_provider_quota(
      'cloudflare', '@cf/qwen/qwen3.8-27b', 'provider', repeat('f', 64),
      100, 200, NULL, NULL, NULL, NULL, 10000, 'utc-calendar-day'
    );
    RAISE EXCEPTION 'Cloudflare account-wide Neuron budget was not enforced across models';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%free quota exhausted or insufficient%' THEN RAISE; END IF;
  END;
END;
$cloudflare$;
RESET ROLE;

ROLLBACK;
