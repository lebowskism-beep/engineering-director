DO $test$
DECLARE
  definition text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO definition
  FROM pg_constraint
  WHERE conrelid = 'app.project_artifacts'::regclass
    AND conname = 'project_artifacts_producing_lane_check';
  IF definition IS NULL OR definition NOT LIKE '%user-upload%' THEN
    RAISE EXCEPTION 'Artifact producer constraint does not permit the explicit user-upload lane';
  END IF;
END
$test$;
