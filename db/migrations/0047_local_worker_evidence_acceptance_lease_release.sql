-- Permit a worker result to release its task lease while immutable evidence
-- awaits the separate Axiom acceptance decision.
BEGIN;

DO $preconditions$
BEGIN
  IF NOT pg_has_role(current_user, 'ed_table_owner', 'MEMBER') THEN
    RAISE EXCEPTION 'Migration identity must be a member of ed_table_owner';
  END IF;
END;
$preconditions$;

GRANT CREATE ON SCHEMA app TO ed_table_owner;
SET ROLE ed_table_owner;

ALTER TABLE app.agent_tasks
  DROP CONSTRAINT agent_tasks_lease_state_check;

ALTER TABLE app.agent_tasks
  ADD CONSTRAINT agent_tasks_lease_state_check
  CHECK (
    (
      status <> 'running'
      AND lease_owner IS NULL
      AND lease_token IS NULL
      AND lease_expires_at IS NULL
    )
    OR
    (
      status = 'running'
      AND lease_owner IS NOT NULL
      AND lease_token IS NOT NULL
      AND lease_expires_at IS NOT NULL
    )
    OR
    (
      status = 'running'
      AND error_code IS NOT DISTINCT FROM 'local_worker_evidence_pending_acceptance'
      AND lease_owner IS NULL
      AND lease_token IS NULL
      AND lease_expires_at IS NULL
    )
  );

RESET ROLE;
REVOKE CREATE ON SCHEMA app FROM ed_table_owner;

INSERT INTO app.schema_migrations (migration_id)
VALUES ('0047_local_worker_evidence_acceptance_lease_release')
ON CONFLICT (migration_id) DO NOTHING;

COMMIT;
