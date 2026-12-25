DO $$
BEGIN
  IF to_regclass('app.provider_quota_reservations') IS NULL THEN
    RAISE EXCEPTION 'provider quota reservation ledger table was not created';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_indexes
    WHERE schemaname = 'app'
      AND indexname = 'provider_quota_reservations_window_idx'
  ) THEN
    RAISE EXCEPTION 'provider quota window index was not created';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_indexes
    WHERE schemaname = 'app'
      AND indexname = 'provider_quota_reservations_provider_window_idx'
  ) THEN
    RAISE EXCEPTION 'provider-wide quota window index was not created';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'app'
      AND table_name = 'provider_quota_reservations'
      AND column_name = 'idempotency_key'
  ) THEN
    RAISE EXCEPTION 'provider quota idempotency key column was not created';
  END IF;
END
$$;
