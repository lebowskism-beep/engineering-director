-- Provider-neutral free-tier quota ledger.
-- Runs after the signed tenant RLS boundary (0014). Runtime access is limited
-- to narrow SECURITY DEFINER functions owned by ed_function_owner.

BEGIN;

DO $preconditions$
BEGIN
  IF NOT pg_has_role(current_user, 'ed_table_owner', 'MEMBER')
     OR NOT pg_has_role(current_user, 'ed_function_owner', 'MEMBER') THEN
    RAISE EXCEPTION 'Migration identity must be a member of ed_table_owner and ed_function_owner';
  END IF;
END;
$preconditions$;

SET ROLE ed_table_owner;
GRANT CREATE ON SCHEMA app TO ed_table_owner, ed_function_owner;
GRANT USAGE ON SCHEMA app TO ed_function_owner;

CREATE TABLE app.provider_quota_reservations (
  id uuid PRIMARY KEY,
  provider_id text NOT NULL CHECK (provider_id IN ('groq', 'gemini', 'nvidia-nim', 'cloudflare')),
  model_id text NOT NULL,
  idempotency_key text NOT NULL CHECK (idempotency_key ~ '^[a-f0-9]{64}$'),
  estimated_tokens integer NOT NULL DEFAULT 0 CHECK (estimated_tokens >= 0),
  estimated_neurons integer NOT NULL DEFAULT 0 CHECK (estimated_neurons >= 0),
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'submitted', 'response_received', 'ambiguous')),
  provider_request_id text,
  requests_reset_at timestamptz,
  tokens_reset_at timestamptz,
  remaining_requests integer CHECK (remaining_requests IS NULL OR remaining_requests >= 0),
  remaining_tokens integer CHECK (remaining_tokens IS NULL OR remaining_tokens >= 0),
  quota_observed_at timestamptz,
  actual_tokens integer CHECK (actual_tokens IS NULL OR actual_tokens >= 0),
  actual_neurons integer CHECK (actual_neurons IS NULL OR actual_neurons >= 0),
  reserved_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_id, model_id, idempotency_key)
);

ALTER TABLE app.provider_quota_reservations OWNER TO ed_table_owner;
ALTER TABLE app.provider_quota_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.provider_quota_reservations FORCE ROW LEVEL SECURITY;
CREATE POLICY ed_table_owner_all ON app.provider_quota_reservations
  FOR ALL TO ed_table_owner USING (true) WITH CHECK (true);
CREATE POLICY ed_function_owner_all ON app.provider_quota_reservations
  FOR ALL TO ed_function_owner USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON app.provider_quota_reservations TO ed_function_owner;

CREATE INDEX provider_quota_reservations_window_idx
  ON app.provider_quota_reservations (provider_id, model_id, reserved_at);
CREATE INDEX provider_quota_reservations_provider_window_idx
  ON app.provider_quota_reservations (provider_id, reserved_at);

RESET ROLE;
SET ROLE ed_function_owner;

CREATE OR REPLACE FUNCTION app.reserve_provider_quota(
  p_provider_id text,
  p_model_id text,
  p_quota_scope text,
  p_idempotency_key text,
  p_estimated_tokens integer,
  p_estimated_neurons integer,
  p_requests_per_minute integer,
  p_requests_per_day integer,
  p_tokens_per_minute integer,
  p_tokens_per_day integer,
  p_neurons_per_day integer,
  p_daily_window text
)
RETURNS TABLE (
  request_key uuid,
  idempotency_key text,
  estimated_tokens integer,
  estimated_neurons integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app, pg_temp
AS $function$
DECLARE
  window_start timestamptz;
  requests_window_start timestamptz;
  tokens_window_start timestamptz;
  latest_requests_reset_at timestamptz;
  latest_tokens_reset_at timestamptz;
  latest_remaining_requests integer;
  latest_remaining_tokens integer;
  latest_quota_observed_at timestamptz;
  quota_usage record;
  new_request_key uuid;
BEGIN
  IF p_idempotency_key IS NULL OR p_idempotency_key !~ '^[a-f0-9]{64}$'
     OR p_estimated_tokens IS NULL OR p_estimated_tokens < 0
     OR p_estimated_neurons IS NULL OR p_estimated_neurons < 0
     OR (p_estimated_tokens = 0 AND p_estimated_neurons = 0) THEN
    RAISE EXCEPTION 'Invalid provider quota reservation request';
  END IF;

  -- Database-enforced hard ceilings prevent a caller from raising free limits.
  IF p_provider_id = 'groq' THEN
    IF p_model_id IS NULL OR p_model_id NOT IN ('openai/gpt-oss-120b', 'qwen/qwen3.8-27b')
       OR p_quota_scope IS DISTINCT FROM 'model'
       OR p_requests_per_minute IS NULL OR p_requests_per_minute < 1 OR p_requests_per_minute > 10
       OR p_requests_per_day IS NULL OR p_requests_per_day < 1 OR p_requests_per_day > 100
       OR p_tokens_per_minute IS NULL OR p_tokens_per_minute < 1 OR p_tokens_per_minute > 8000
       OR p_tokens_per_day IS NULL OR p_tokens_per_day < 1 OR p_tokens_per_day > 200000
       OR p_neurons_per_day IS NOT NULL
       OR p_daily_window IS DISTINCT FROM 'provider-header' THEN
      RAISE EXCEPTION 'Groq quota policy exceeds reviewed free-plan limits';
    END IF;
  ELSIF p_provider_id = 'gemini' THEN
    IF p_model_id IS NULL OR p_model_id NOT IN ('gemini-3.5-flash-lite', 'gemini-3.8-flash')
       OR p_quota_scope IS DISTINCT FROM 'model'
       OR p_requests_per_minute IS NULL OR p_requests_per_minute < 1
       OR p_requests_per_day IS NULL OR p_requests_per_day < 1
       OR p_tokens_per_minute IS NULL OR p_tokens_per_minute < 1
       OR p_tokens_per_day IS NOT NULL
       OR p_neurons_per_day IS NOT NULL
       OR p_daily_window IS DISTINCT FROM 'america-los-angeles'
       OR (p_model_id = 'gemini-3.5-flash-lite' AND p_requests_per_minute > 15)
       OR (p_model_id = 'gemini-3.8-flash' AND p_requests_per_minute > 5)
       OR (p_model_id = 'gemini-3.5-flash-lite' AND p_requests_per_day > 500)
       OR (p_model_id = 'gemini-3.8-flash' AND p_requests_per_day > 20)
       OR p_tokens_per_minute > 250000 THEN
      RAISE EXCEPTION 'Gemini quota policy exceeds reviewed free-tier ceilings';
    END IF;
  ELSIF p_provider_id = 'nvidia-nim' THEN
    IF p_model_id NOT IN ('moonshotai/kimi-k3.1-pro', 'z-ai/glm-5.3-flash', 'nvidia/nemotron-3-ultra-550b-a55b')
       OR p_quota_scope IS DISTINCT FROM 'provider'
       OR p_requests_per_minute IS NULL OR p_requests_per_minute < 1 OR p_requests_per_minute > 40
       OR p_requests_per_day IS NULL OR p_requests_per_day < 1 OR p_requests_per_day > 400
       OR p_tokens_per_minute IS NOT NULL
       OR p_tokens_per_day IS NOT NULL
       OR p_neurons_per_day IS NOT NULL
       OR p_daily_window IS DISTINCT FROM 'rolling-24h' THEN
      RAISE EXCEPTION 'NVIDIA NIM quota policy exceeds internal evaluation self-caps';
    END IF;
  ELSIF p_provider_id = 'cloudflare' THEN
    IF p_model_id IS DISTINCT FROM '@cf/qwen/qwen3.8-27b'
       OR p_quota_scope IS DISTINCT FROM 'provider'
       OR p_requests_per_minute IS NOT NULL
       OR p_requests_per_day IS NOT NULL
       OR p_tokens_per_minute IS NOT NULL
       OR p_tokens_per_day IS NOT NULL
       OR p_neurons_per_day IS NULL OR p_neurons_per_day < 1 OR p_neurons_per_day > 10000
       OR p_daily_window IS DISTINCT FROM 'utc-calendar-day' THEN
      RAISE EXCEPTION 'Cloudflare quota policy exceeds Workers Free Neuron allocation';
    END IF;
  ELSE
    RAISE EXCEPTION 'Unsupported free provider';
  END IF;

  IF p_quota_scope = 'provider' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(
      'engineering-director:provider-quota:' || p_provider_id || ':provider-account', 0
    ));
  ELSE
    PERFORM pg_advisory_xact_lock(hashtextextended(
      'engineering-director:provider-quota:' || p_provider_id || ':' || p_model_id, 0
    ));
  END IF;

  IF EXISTS (
    SELECT 1 FROM app.provider_quota_reservations r
    WHERE r.provider_id = p_provider_id
      AND r.model_id = p_model_id
      AND r.idempotency_key = p_idempotency_key
  ) THEN
    RAISE EXCEPTION 'Task-step request was already reserved or attempted; do not retry an ambiguous provider call';
  END IF;

  window_start := CASE p_daily_window
    WHEN 'provider-header' THEN now() - interval '24 hours'
    WHEN 'rolling-24h' THEN now() - interval '24 hours'
    WHEN 'utc-calendar-day' THEN date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
    WHEN 'america-los-angeles' THEN date_trunc('day', now() AT TIME ZONE 'America/Los_Angeles') AT TIME ZONE 'America/Los_Angeles'
    ELSE NULL
  END;
  IF window_start IS NULL THEN
    RAISE EXCEPTION 'Unsupported provider quota reset window';
  END IF;

  requests_window_start := window_start;
  tokens_window_start := now() - interval '1 minute';
  IF p_provider_id = 'groq' THEN
    SELECT r.requests_reset_at, r.tokens_reset_at, r.remaining_requests,
           r.remaining_tokens, r.quota_observed_at
    INTO latest_requests_reset_at, latest_tokens_reset_at, latest_remaining_requests,
         latest_remaining_tokens, latest_quota_observed_at
    FROM app.provider_quota_reservations r
    WHERE r.provider_id = p_provider_id AND r.model_id = p_model_id
      AND (r.requests_reset_at IS NOT NULL OR r.tokens_reset_at IS NOT NULL
           OR r.remaining_requests IS NOT NULL OR r.remaining_tokens IS NOT NULL)
    ORDER BY r.quota_observed_at DESC NULLS LAST
    LIMIT 1;

    IF latest_requests_reset_at IS NOT NULL THEN
      requests_window_start := CASE
        WHEN latest_requests_reset_at > now() THEN latest_requests_reset_at - interval '24 hours'
        ELSE latest_requests_reset_at
      END;
    END IF;
    IF latest_tokens_reset_at IS NOT NULL THEN
      tokens_window_start := CASE
        WHEN latest_tokens_reset_at > now() THEN latest_tokens_reset_at - interval '1 minute'
        ELSE latest_tokens_reset_at
      END;
    END IF;
  END IF;

  SELECT
    count(*) FILTER (WHERE r.reserved_at >= now() - interval '1 minute')::integer AS rpm,
    count(*) FILTER (WHERE r.reserved_at >= requests_window_start)::integer AS rpd,
    coalesce(sum(r.estimated_tokens) FILTER (WHERE r.reserved_at >= tokens_window_start), 0)::integer AS tpm,
    coalesce(sum(r.estimated_tokens) FILTER (WHERE r.reserved_at >= window_start), 0)::integer AS tpd,
    coalesce(sum(r.estimated_neurons) FILTER (WHERE r.reserved_at >= window_start), 0)::integer AS npd,
    count(*) FILTER (WHERE r.reserved_at >= requests_window_start
      AND latest_quota_observed_at IS NOT NULL AND r.reserved_at > latest_quota_observed_at)::integer AS requests_after_snapshot,
    coalesce(sum(r.estimated_tokens) FILTER (WHERE r.reserved_at >= tokens_window_start
      AND latest_quota_observed_at IS NOT NULL AND r.reserved_at > latest_quota_observed_at), 0)::integer AS tokens_after_snapshot
  INTO quota_usage
  FROM app.provider_quota_reservations r
  WHERE r.provider_id = p_provider_id
    AND (p_quota_scope = 'provider' OR r.model_id = p_model_id)
    AND r.reserved_at >= least(window_start, requests_window_start, tokens_window_start);

  IF (p_requests_per_minute IS NOT NULL AND quota_usage.rpm >= p_requests_per_minute)
     OR (p_requests_per_day IS NOT NULL AND quota_usage.rpd >= p_requests_per_day)
     OR (p_tokens_per_minute IS NOT NULL AND quota_usage.tpm + p_estimated_tokens > p_tokens_per_minute)
     OR (p_tokens_per_day IS NOT NULL AND quota_usage.tpd + p_estimated_tokens > p_tokens_per_day)
     OR (p_neurons_per_day IS NOT NULL AND quota_usage.npd + p_estimated_neurons > p_neurons_per_day)
     OR (p_provider_id = 'groq' AND latest_requests_reset_at > now()
       AND latest_remaining_requests IS NOT NULL
       AND latest_remaining_requests - quota_usage.requests_after_snapshot <= 0)
     OR (p_provider_id = 'groq' AND latest_tokens_reset_at > now()
       AND latest_remaining_tokens IS NOT NULL
       AND latest_remaining_tokens - quota_usage.tokens_after_snapshot < p_estimated_tokens) THEN
    RAISE EXCEPTION '% free quota exhausted or insufficient; task must stop at its durable checkpoint', p_provider_id;
  END IF;

  new_request_key := gen_random_uuid();
  INSERT INTO app.provider_quota_reservations (
    id, provider_id, model_id, idempotency_key,
    estimated_tokens, estimated_neurons, status
  ) VALUES (
    new_request_key, p_provider_id, p_model_id, p_idempotency_key,
    p_estimated_tokens, p_estimated_neurons, 'reserved'
  );

  request_key := new_request_key;
  idempotency_key := p_idempotency_key;
  estimated_tokens := p_estimated_tokens;
  estimated_neurons := p_estimated_neurons;
  RETURN NEXT;
END;
$function$;

CREATE OR REPLACE FUNCTION app.update_provider_quota_reservation(
  p_request_key uuid,
  p_status text,
  p_provider_request_id text DEFAULT NULL,
  p_requests_reset_at timestamptz DEFAULT NULL,
  p_tokens_reset_at timestamptz DEFAULT NULL,
  p_remaining_requests integer DEFAULT NULL,
  p_remaining_tokens integer DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app, pg_temp
AS $function$
DECLARE
  updated boolean := false;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('submitted', 'response_received', 'ambiguous') THEN
    RAISE EXCEPTION 'Invalid provider quota reservation status';
  END IF;
  UPDATE app.provider_quota_reservations
  SET status = p_status,
      provider_request_id = coalesce(p_provider_request_id, provider_request_id),
      requests_reset_at = coalesce(p_requests_reset_at, requests_reset_at),
      tokens_reset_at = coalesce(p_tokens_reset_at, tokens_reset_at),
      remaining_requests = coalesce(p_remaining_requests, remaining_requests),
      remaining_tokens = coalesce(p_remaining_tokens, remaining_tokens),
      quota_observed_at = CASE
        WHEN p_requests_reset_at IS NOT NULL OR p_tokens_reset_at IS NOT NULL
          OR p_remaining_requests IS NOT NULL OR p_remaining_tokens IS NOT NULL
        THEN now() ELSE quota_observed_at END,
      updated_at = now()
  WHERE id = p_request_key
    AND status IN ('reserved', 'submitted')
  RETURNING true INTO updated;
  RETURN coalesce(updated, false);
END;
$function$;

ALTER FUNCTION app.reserve_provider_quota(text, text, text, text, integer, integer, integer, integer, integer, integer, integer, text)
  OWNER TO ed_function_owner;
ALTER FUNCTION app.update_provider_quota_reservation(uuid, text, text, timestamptz, timestamptz, integer, integer)
  OWNER TO ed_function_owner;
ALTER FUNCTION app.reserve_provider_quota(text, text, text, text, integer, integer, integer, integer, integer, integer, integer, text)
  SET search_path = pg_catalog, app, pg_temp;
ALTER FUNCTION app.update_provider_quota_reservation(uuid, text, text, timestamptz, timestamptz, integer, integer)
  SET search_path = pg_catalog, app, pg_temp;
REVOKE ALL ON FUNCTION app.reserve_provider_quota(text, text, text, text, integer, integer, integer, integer, integer, integer, integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.update_provider_quota_reservation(uuid, text, text, timestamptz, timestamptz, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reserve_provider_quota(text, text, text, text, integer, integer, integer, integer, integer, integer, integer, text) TO ed_runtime;
GRANT EXECUTE ON FUNCTION app.update_provider_quota_reservation(uuid, text, text, timestamptz, timestamptz, integer, integer) TO ed_runtime;

RESET ROLE;
SET ROLE ed_table_owner;
REVOKE CREATE ON SCHEMA app FROM ed_table_owner, ed_function_owner, PUBLIC, ed_runtime;
RESET ROLE;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0015_provider_quota_ledger')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
