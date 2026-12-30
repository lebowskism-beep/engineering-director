DO $assert_execution_target_schema$
DECLARE
  default_expression text;
  not_null_value boolean;
  constraint_expression text;
  index_definition text;
  trigger_definition text;
  active_job_index_unique boolean;
  active_job_index_definition text;
BEGIN
  SELECT pg_catalog.pg_get_expr(attribute_default.adbin, attribute_default.adrelid)
    INTO default_expression
  FROM pg_catalog.pg_attribute AS attribute
  INNER JOIN pg_catalog.pg_attrdef AS attribute_default
    ON attribute_default.adrelid = attribute.attrelid
   AND attribute_default.adnum = attribute.attnum
  WHERE attribute.attrelid = 'app.agent_tasks'::regclass
    AND attribute.attname = 'execution_target'
    AND NOT attribute.attisdropped;

  SELECT attribute.attnotnull INTO not_null_value
  FROM pg_catalog.pg_attribute AS attribute
  WHERE attribute.attrelid = 'app.agent_tasks'::regclass
    AND attribute.attname = 'execution_target'
    AND NOT attribute.attisdropped;

  SELECT pg_catalog.pg_get_constraintdef(constraint_row.oid)
    INTO constraint_expression
  FROM pg_catalog.pg_constraint AS constraint_row
  WHERE constraint_row.conrelid = 'app.agent_tasks'::regclass
    AND constraint_row.contype = 'c'
    AND pg_catalog.pg_get_constraintdef(constraint_row.oid) LIKE '%execution_target%';

  SELECT pg_catalog.pg_get_indexdef(index_row.indexrelid)
    INTO index_definition
  FROM pg_catalog.pg_index AS index_row
  INNER JOIN pg_catalog.pg_class AS index_class ON index_class.oid = index_row.indexrelid
  WHERE index_row.indrelid = 'app.agent_tasks'::regclass
    AND index_class.relname = 'agent_tasks_local_worker_ready_idx';

  SELECT pg_catalog.pg_get_functiondef('app.enforce_local_worker_job_execution_grant()'::regprocedure)
    INTO trigger_definition;

  SELECT index_row.indisunique
    INTO active_job_index_unique
  FROM pg_catalog.pg_index AS index_row
  INNER JOIN pg_catalog.pg_class AS index_class ON index_class.oid = index_row.indexrelid
  WHERE index_row.indrelid = 'app.local_worker_jobs'::regclass
    AND index_class.relname = 'local_worker_jobs_one_active_task_idx';

  SELECT pg_catalog.pg_get_indexdef(index_row.indexrelid)
    INTO active_job_index_definition
  FROM pg_catalog.pg_index AS index_row
  INNER JOIN pg_catalog.pg_class AS index_class ON index_class.oid = index_row.indexrelid
  WHERE index_row.indrelid = 'app.local_worker_jobs'::regclass
    AND index_class.relname = 'local_worker_jobs_one_active_task_idx';

  IF default_expression IS DISTINCT FROM '''provider''::text'
     OR not_null_value IS DISTINCT FROM true
     OR constraint_expression IS NULL
     OR constraint_expression NOT LIKE '%provider%'
     OR constraint_expression NOT LIKE '%local_worker%'
     OR index_definition IS NULL
     OR index_definition NOT LIKE '%execution_target%'
     OR index_definition NOT LIKE '%local_worker%'
     OR trigger_definition NOT LIKE '%task.execution_target%local_worker%'
     OR active_job_index_unique IS DISTINCT FROM true
     OR active_job_index_definition NOT LIKE '%(tenant_id, workspace_id, task_id)%'
     OR active_job_index_definition LIKE '%snapshot_id%' THEN
    RAISE EXCEPTION 'Axiom execution target schema contract is incomplete: default %, not-null %, check %, index %, trigger %, active job unique %, active job index %',
      default_expression, not_null_value, constraint_expression, index_definition, trigger_definition, active_job_index_unique, active_job_index_definition;
  END IF;
END;
$assert_execution_target_schema$;
