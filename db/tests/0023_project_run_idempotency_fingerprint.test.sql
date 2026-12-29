DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger AS trigger
    WHERE trigger.tgrelid = 'app.agent_orchestrations'::regclass
      AND trigger.tgname = 'agent_orchestrations_reject_project_run_plan_mutation'
      AND pg_get_triggerdef(trigger.oid) ILIKE '%request_fingerprint%'
      AND NOT trigger.tgisinternal
  ) THEN
    RAISE EXCEPTION 'project-run immutability trigger does not cover request_fingerprint';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'app.agent_orchestrations'::regclass
      AND conname = 'agent_orchestrations_request_fingerprint_check'
  ) THEN
    RAISE EXCEPTION 'project-run fingerprint format constraint is missing';
  END IF;

  IF pg_get_functiondef('app.reject_project_run_plan_mutation()'::regprocedure)
      NOT LIKE '%OLD.request_fingerprint IS DISTINCT FROM NEW.request_fingerprint%' THEN
    RAISE EXCEPTION 'project-run immutability function does not compare request_fingerprint';
  END IF;
END;
$$;
