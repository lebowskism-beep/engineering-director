-- Bind the original user brief and immutable plan snapshot to the durable orchestration row.
-- This keeps project identity and task-graph lifecycle in one tenant-scoped aggregate.
BEGIN;

ALTER TABLE app.agent_orchestrations
  ADD COLUMN project_name text,
  ADD COLUMN objective text,
  ADD COLUMN project_brief jsonb,
  ADD COLUMN plan_snapshot jsonb,
  ADD COLUMN acceptance_criteria jsonb,
  ADD COLUMN request_key text,
  ADD COLUMN source_revision text;

ALTER TABLE app.agent_orchestrations
  ADD CONSTRAINT agent_orchestrations_project_name_check
    CHECK (project_name IS NULL OR length(project_name) BETWEEN 1 AND 160),
  ADD CONSTRAINT agent_orchestrations_objective_check
    CHECK (objective IS NULL OR length(objective) BETWEEN 1 AND 4000),
  ADD CONSTRAINT agent_orchestrations_project_brief_check
    CHECK (project_brief IS NULL OR (jsonb_typeof(project_brief) = 'object' AND octet_length(project_brief::text) <= 32768)),
  ADD CONSTRAINT agent_orchestrations_plan_snapshot_check
    CHECK (plan_snapshot IS NULL OR (jsonb_typeof(plan_snapshot) = 'object' AND octet_length(plan_snapshot::text) <= 65536)),
  ADD CONSTRAINT agent_orchestrations_acceptance_criteria_check
    CHECK (acceptance_criteria IS NULL OR (jsonb_typeof(acceptance_criteria) = 'array' AND jsonb_array_length(acceptance_criteria) BETWEEN 1 AND 200 AND octet_length(acceptance_criteria::text) <= 16384)),
  ADD CONSTRAINT agent_orchestrations_request_key_check
    CHECK (request_key IS NULL OR length(request_key) BETWEEN 1 AND 200),
  ADD CONSTRAINT agent_orchestrations_source_revision_check
    CHECK (source_revision IS NULL OR length(source_revision) BETWEEN 1 AND 200),
  ADD CONSTRAINT agent_orchestrations_project_run_metadata_check
    CHECK (
      (project_name IS NULL AND objective IS NULL AND project_brief IS NULL
        AND plan_snapshot IS NULL AND acceptance_criteria IS NULL AND request_key IS NULL)
      OR
      (project_name IS NOT NULL AND objective IS NOT NULL AND project_brief IS NOT NULL
        AND plan_snapshot IS NOT NULL AND acceptance_criteria IS NOT NULL AND request_key IS NOT NULL)
    );

CREATE UNIQUE INDEX agent_orchestrations_project_run_request_key_idx
  ON app.agent_orchestrations (tenant_id, workspace_id, request_key)
  WHERE request_key IS NOT NULL;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0022_durable_project_run_metadata')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
