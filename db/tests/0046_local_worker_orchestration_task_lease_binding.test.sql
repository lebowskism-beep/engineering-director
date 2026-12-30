DO $assert_task_lease_binding_schema$
DECLARE
  token_column boolean;
  attempt_column boolean;
  binding_constraint text;
  trigger_definition text;
BEGIN
  SELECT count(*) = 2
    INTO token_column
  FROM pg_catalog.pg_attribute
  WHERE attrelid = 'app.local_worker_jobs'::regclass
    AND attname IN ('task_lease_token', 'task_attempt_number')
    AND NOT attisdropped;

  SELECT pg_catalog.pg_get_constraintdef(oid)
    INTO binding_constraint
  FROM pg_catalog.pg_constraint
  WHERE conrelid = 'app.local_worker_jobs'::regclass
    AND conname = 'local_worker_jobs_task_lease_binding_check';

  SELECT pg_catalog.pg_get_functiondef('app.enforce_local_worker_task_lease_binding()'::regprocedure)
    INTO trigger_definition;

  IF token_column IS DISTINCT FROM true
     OR binding_constraint IS NULL
     OR binding_constraint NOT LIKE '%task_lease_token%'
     OR binding_constraint NOT LIKE '%task_attempt_number%'
     OR trigger_definition NOT LIKE '%task lease fence%'
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_trigger
       WHERE tgrelid = 'app.local_worker_jobs'::regclass
         AND tgname = 'local_worker_jobs_require_task_lease_binding'
         AND NOT tgisinternal
     ) THEN
    RAISE EXCEPTION 'Local-worker task lease binding schema contract is incomplete';
  END IF;
END;
$assert_task_lease_binding_schema$;
