import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  new URL("../../db/migrations/0001_application_foundation.sql", import.meta.url),
  "utf8",
);
const modelPreferencesMigration = readFileSync(
  new URL("../../db/migrations/0002_user_model_preferences.sql", import.meta.url),
  "utf8",
);

const spritesExecRegistryMigration = readFileSync(
  new URL("../../db/migrations/0004_sprites_exec_registry.sql", import.meta.url),
  "utf8",
);

const workspaceSnapshotsMigration = readFileSync(
  new URL("../../db/migrations/0003_workspace_snapshots.sql", import.meta.url),
  "utf8",
);

const recursiveLearningMigration = readFileSync(
  new URL("../../db/migrations/0010_project_intelligence_recursive_learning.sql", import.meta.url),
  "utf8",
);
const orchestrationLeasesMigration = readFileSync(
  new URL("../../db/migrations/0011_orchestration_task_leases.sql", import.meta.url),
  "utf8",
);

const spritesExecTerminationOutboxMigration = readFileSync(
  new URL("../../db/migrations/0009_sprites_exec_termination_outbox.sql", import.meta.url),
  "utf8",
);

describe("application foundation migration contract", () => {
  it("keeps provider-owned Neon auth tables outside the application migration", () => {
    expect(migration).toContain("CREATE SCHEMA IF NOT EXISTS app");
    expect(migration).toContain("Neon Managed Better Auth owns its separate neon_auth schema");
    expect(migration).not.toMatch(/CREATE\s+TABLE[^;]*neon_auth\./i);
  });

  it("creates the required tenant and durable-operation tables", () => {
    for (const table of [
      "tenants",
      "tenant_memberships",
      "workspaces",
      "agent_sessions",
      "approvals",
      "operations",
      "quota_reservations",
      "audit_events",
      "schema_migrations",
    ]) {
      expect(migration).toContain(`CREATE TABLE IF NOT EXISTS app.${table}`);
    }
  });

  it("uses tenant-scoped foreign keys for owned resources", () => {
    expect(migration).toContain("FOREIGN KEY (tenant_id, workspace_id)");
    expect(migration).toContain("FOREIGN KEY (tenant_id, workspace_id, session_id)");
    expect(migration).toContain("FOREIGN KEY (tenant_id, workspace_id, approval_id)");
    expect(migration).toContain("FOREIGN KEY (tenant_id, operation_id)");
    expect(migration).toContain("FOREIGN KEY (tenant_id, user_subject)");
    expect(migration).toContain("REFERENCES app.tenant_memberships (tenant_id, user_subject)");
  });

  it("enforces idempotency keys and payload hashes", () => {
    expect(migration).toContain("UNIQUE (tenant_id, workspace_id, operation_key)");
    expect(migration).toContain("payload_hash text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$')");
    expect(migration).toContain("'needs_reconciliation'");
  });

  it("stores fencing, lease, approval, quota, and bounded audit metadata", () => {
    expect(migration).toContain("next_fencing_token bigint");
    expect(migration).toContain("lease_expires_at timestamptz");
    expect(migration).toContain("action_hash text NOT NULL");
    expect(migration).toContain("CREATE TABLE IF NOT EXISTS app.quota_reservations");
    expect(migration).toContain("octet_length(details::text) <= 16384");
  });

  it("restricts persisted model preferences to the reviewed provider allowlist", () => {
    expect(modelPreferencesMigration).toContain("CREATE TABLE app.user_preferences");
    expect(modelPreferencesMigration).toContain("'openai/gpt-5.4-mini'");
    expect(modelPreferencesMigration).toContain("'openai/gpt-5.5'");
    expect(modelPreferencesMigration).toContain("'anthropic/claude-sonnet-5.5'");
  });

  it("creates immutable tenant-scoped workspace snapshot metadata", () => {
    expect(workspaceSnapshotsMigration).toContain("CREATE TABLE IF NOT EXISTS app.workspace_snapshots");
    expect(workspaceSnapshotsMigration).toContain("UNIQUE (tenant_id, operation_id)");
    expect(workspaceSnapshotsMigration).toContain("FOREIGN KEY (tenant_id, workspace_id)");
    expect(workspaceSnapshotsMigration).toContain("archive_sha256");
    expect(workspaceSnapshotsMigration).toContain("manifest_sha256");
    expect(workspaceSnapshotsMigration).toContain("workspaces_last_checkpoint_fk");
    expect(workspaceSnapshotsMigration).toContain("'needs_reconciliation'");
    expect(workspaceSnapshotsMigration).toContain("VALUES ('0003_workspace_snapshots')");
  });


  it("creates a tenant-scoped durable Sprites exec registry without storing process payloads", () => {
    expect(spritesExecRegistryMigration).toContain("CREATE TABLE IF NOT EXISTS app.sprites_exec_processes");
    expect(spritesExecRegistryMigration).toContain("FOREIGN KEY (tenant_id, eve_session_id)");
    expect(spritesExecRegistryMigration).toContain("REFERENCES app.agent_sessions (tenant_id, eve_session_id)");
    expect(spritesExecRegistryMigration).toContain("UNIQUE (tenant_id, exec_session_id)");
    expect(spritesExecRegistryMigration).toContain("output_offset bigint NOT NULL DEFAULT 0");
    expect(spritesExecRegistryMigration).toContain("CHECK (lifecycle_state NOT IN ('running', 'exited') OR exec_session_id IS NOT NULL)");
    expect(spritesExecRegistryMigration).toContain("version bigint NOT NULL DEFAULT 0");
    expect(spritesExecRegistryMigration).toContain("attach_lease_expires_at timestamptz");
    expect(spritesExecRegistryMigration).toContain("lifecycle_state IN ('starting', 'running', 'exited', 'cancelled', 'lost', 'failed')");
    expect(spritesExecRegistryMigration).toContain("VALUES ('0004_sprites_exec_registry')");
    expect(spritesExecRegistryMigration).not.toMatch(/^\s*(command|environment|stdout|stderr|output_bytes|credential)\s+(text|jsonb|bytea)/im);
  });

  it("records the migration in the same transaction", () => {
    expect(migration.indexOf("BEGIN;")).toBeGreaterThanOrEqual(0);
    expect(migration.indexOf("BEGIN;")).toBeLessThan(migration.indexOf("CREATE SCHEMA IF NOT EXISTS app;"));
    expect(migration).toContain("VALUES ('0001_application_foundation')");
    expect(migration.trimEnd().endsWith("COMMIT;")).toBe(true);
  });
});


describe("Sprites durable termination outbox migration contract", () => {
  it("binds termination intents to the exact tenant, session, and process identity", () => {
    expect(spritesExecTerminationOutboxMigration).toContain(
      "UNIQUE (tenant_id, process_id)",
    );
    expect(spritesExecTerminationOutboxMigration).toContain(
      "FOREIGN KEY (tenant_id, process_id)",
    );
    expect(spritesExecTerminationOutboxMigration).toContain(
      "FOREIGN KEY (tenant_id, eve_session_id, provider_process_id)",
    );
    expect(spritesExecTerminationOutboxMigration).toContain(
      "FOREIGN KEY (tenant_id, exec_session_id)",
    );
  });

  it("requires fenced leases and a resolved timestamp for completed intents", () => {
    expect(spritesExecTerminationOutboxMigration).toContain(
      "CHECK (status IN ('pending', 'leased', 'resolved'))",
    );
    expect(spritesExecTerminationOutboxMigration).toContain("lease_token uuid");
    expect(spritesExecTerminationOutboxMigration).toContain("lease_expires_at timestamptz");
    expect(spritesExecTerminationOutboxMigration).toContain(
      "CHECK ((status = 'resolved') = (resolved_at IS NOT NULL))",
    );
    expect(spritesExecTerminationOutboxMigration).toContain(
      "WHERE status = 'leased'",
    );
  });
});


describe("orchestration task lease migration contract", () => {
  it("requires expiring worker leases for running tasks and clears leases otherwise", () => {
    expect(orchestrationLeasesMigration).toContain("lease_owner text");
    expect(orchestrationLeasesMigration).toContain("lease_token uuid");
    expect(orchestrationLeasesMigration).toContain("lease_expires_at timestamptz");
    expect(orchestrationLeasesMigration).toContain("status = 'running'");
    expect(orchestrationLeasesMigration).toContain("VALUES ('0011_orchestration_task_leases')");
    expect(orchestrationLeasesMigration.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(orchestrationLeasesMigration).not.toMatch(/DROP\s+(TABLE|SCHEMA)|TRUNCATE\s+/i);
  });
});

describe("recursive learning persistence migration contract", () => {
  it("creates tenant/workspace-scoped memory and durable task graph tables", () => {
    for (const table of [
      "project_memory_records",
      "agent_orchestrations",
      "agent_tasks",
      "agent_task_dependencies",
    ]) {
      expect(recursiveLearningMigration).toContain(`CREATE TABLE IF NOT EXISTS app.${table}`);
    }
    expect(recursiveLearningMigration).toContain("FOREIGN KEY (tenant_id, workspace_id)");
    expect(recursiveLearningMigration).toContain("UNIQUE (tenant_id, workspace_id, orchestration_id, id)");
    expect(recursiveLearningMigration).toContain("CHECK (task_id <> depends_on_task_id)");
    expect(recursiveLearningMigration).toContain("CHECK (attempt_count <= max_attempts)");
  });

  it("persists immutable synthesis lineage and caretaker audit metadata", () => {
    expect(recursiveLearningMigration).toContain("CREATE TABLE IF NOT EXISTS app.knowledge_snapshots");
    expect(recursiveLearningMigration).toContain("checksum_sha256 text NOT NULL");
    expect(recursiveLearningMigration).toContain("CREATE TABLE IF NOT EXISTS app.knowledge_insights");
    expect(recursiveLearningMigration).toContain("validator_subject <> author_subject");
    expect(recursiveLearningMigration).toContain("CREATE TABLE IF NOT EXISTS app.caretaker_artifacts");
    expect(recursiveLearningMigration).toContain("CREATE TABLE IF NOT EXISTS app.caretaker_runs");
    expect(recursiveLearningMigration).toContain("recovery_until timestamptz");
  });

  it("enforces training opt-in, rights, privacy, model licensing, and paid usage gates", () => {
    expect(recursiveLearningMigration).toContain("CREATE TABLE IF NOT EXISTS app.training_datasets");
    expect(recursiveLearningMigration).toContain("CREATE TABLE IF NOT EXISTS app.training_examples");
    expect(recursiveLearningMigration).toContain("CHECK (NOT contains_secrets)");
    expect(recursiveLearningMigration).toContain("CHECK (NOT contains_sensitive_personal_data)");
    expect(recursiveLearningMigration).toContain("CHECK (rights_cleared)");
    expect(recursiveLearningMigration).toContain("CHECK (quality_reviewed)");
    expect(recursiveLearningMigration).toContain("CHECK (opted_in)");
    expect(recursiveLearningMigration).toContain("CHECK (base_model_license_cleared)");
    expect(recursiveLearningMigration).toContain("CHECK (supports_weight_updates)");
    expect(recursiveLearningMigration).toContain("CHECK (resource_class <> 'paid' OR paid_usage_approved)");
    expect(recursiveLearningMigration).toContain("CREATE TABLE IF NOT EXISTS app.model_candidate_evaluations");
    expect(recursiveLearningMigration).toContain("CHECK (evaluator_subject <> author_subject)");
  });

  it("is additive, transactional, and recorded without executing against a live database", () => {
    expect(recursiveLearningMigration).toContain("BEGIN;");
    expect(recursiveLearningMigration).toContain("VALUES ('0010_project_intelligence_recursive_learning')");
    expect(recursiveLearningMigration.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(recursiveLearningMigration).not.toMatch(/DROP\s+(TABLE|SCHEMA)|TRUNCATE\s+/i);
  });
});


const taskActivityMigration = readFileSync(
  new URL("../../db/migrations/0012_durable_task_activity_events.sql", import.meta.url),
  "utf8",
);
const unverifiedWorkerAttributionMigration = readFileSync(
  new URL("../../db/migrations/0013_unverified_worker_actor_attribution.sql", import.meta.url),
  "utf8",
);

describe("durable task activity migration contract", () => {
  it("binds activity rows to the exact tenant, workspace, orchestration, and task", () => {
    expect(taskActivityMigration).toContain("CREATE TABLE app.agent_task_activity_events");
    expect(taskActivityMigration).toContain(
      "FOREIGN KEY (tenant_id, workspace_id, orchestration_id, task_id)",
    );
    expect(taskActivityMigration).toContain(
      "REFERENCES app.agent_tasks (tenant_id, workspace_id, orchestration_id, id)",
    );
    expect(taskActivityMigration).toContain(
      "CHECK (event_type IN ('task.created', 'task.status_changed'))",
    );
    expect(taskActivityMigration).toContain("octet_length(details::text) <= 2048");
  });

  it("protects activity rows against ordinary update, delete, and truncate operations", () => {
    expect(taskActivityMigration).toContain(
      "REVOKE UPDATE, DELETE, TRUNCATE ON app.agent_task_activity_events FROM PUBLIC",
    );
    expect(taskActivityMigration).toContain(
      "BEFORE UPDATE OR DELETE ON app.agent_task_activity_events",
    );
    expect(taskActivityMigration).toContain(
      "BEFORE TRUNCATE ON app.agent_task_activity_events",
    );
    expect(taskActivityMigration).toContain(
      "ENABLE ALWAYS TRIGGER agent_task_activity_events_reject_row_mutation",
    );
    expect(taskActivityMigration).toContain(
      "ENABLE ALWAYS TRIGGER agent_task_activity_events_reject_truncate",
    );
    expect(taskActivityMigration).toContain("USING ERRCODE = '55000'");
  });

  it("records task creation and status transitions in the same migration", () => {
    expect(taskActivityMigration).toContain(
      "AFTER INSERT ON app.agent_tasks",
    );
    expect(taskActivityMigration).toContain(
      "AFTER UPDATE OF status ON app.agent_tasks",
    );
    expect(taskActivityMigration).toContain("OLD.status IS DISTINCT FROM NEW.status");
    expect(taskActivityMigration).toContain(
      "VALUES ('0012_durable_task_activity_events')",
    );
    expect(taskActivityMigration.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(taskActivityMigration).not.toMatch(/(?:^|;)\s*(?:DROP\s+(?:TABLE|SCHEMA)|TRUNCATE\s+)/im);
  });

  it("does not label a lease-owner string as an authenticated worker identity", () => {
    expect(unverifiedWorkerAttributionMigration).toContain(
      "A lease-owner label is not an authenticated worker principal",
    );
    expect(unverifiedWorkerAttributionMigration).toContain(
      "'task.status_changed', 'system', NULL",
    );
    expect(unverifiedWorkerAttributionMigration).toContain(
      "'task.created', 'system', NULL",
    );
    expect(unverifiedWorkerAttributionMigration).not.toContain("NEW.lease_owner");
    expect(unverifiedWorkerAttributionMigration).not.toContain("OLD.lease_owner");
    expect(unverifiedWorkerAttributionMigration).toContain(
      "VALUES ('0013_unverified_worker_actor_attribution')",
    );
    expect(unverifiedWorkerAttributionMigration.trimEnd().endsWith("COMMIT;")).toBe(true);
  });
});


const projectRunMigration = readFileSync(
  new URL("../../db/migrations/0022_durable_project_run_metadata.sql", import.meta.url),
  "utf8",
);

describe("durable project-run metadata migration contract", () => {
  it("stores the user brief, versioned plan, acceptance criteria, idempotency, and source revision on the orchestration aggregate", () => {
    for (const column of ["project_name", "objective", "project_brief", "plan_snapshot", "acceptance_criteria", "request_key", "source_revision"]) {
      expect(projectRunMigration).toContain(`ADD COLUMN ${column}`);
    }
    expect(projectRunMigration).toContain("UNIQUE INDEX agent_orchestrations_project_run_request_key_idx");
    expect(projectRunMigration).toContain("octet_length(project_brief::text) <= 32768");
    expect(projectRunMigration).toContain("octet_length(plan_snapshot::text) <= 65536");
    expect(projectRunMigration).toContain("project-run brief and plan snapshot are immutable");
    expect(projectRunMigration).toContain("BEFORE UPDATE OF plan_version, project_name, objective, project_brief");
    expect(projectRunMigration).toContain("VALUES ('0022_durable_project_run_metadata')");
    expect(projectRunMigration.trimEnd().endsWith("COMMIT;")).toBe(true);
  });

  it("is additive and does not perform destructive schema or data operations", () => {
    expect(projectRunMigration).not.toMatch(/DROP\s+(TABLE|SCHEMA)|TRUNCATE\s+/i);
  });
});

const pairedLocalWorkerRegistryMigration = readFileSync(
  new URL("../../db/migrations/0018_paired_local_worker_registry.sql", import.meta.url),
  "utf8",
);
const pairedLocalWorkerRegistryTest = readFileSync(
  new URL("../../db/tests/0018_paired_local_worker_registry.test.sql", import.meta.url),
  "utf8",
);

describe("paired local worker registry migration contract", () => {
  it("stores workspace-bound worker identities and one-time request nonces", () => {
    expect(pairedLocalWorkerRegistryMigration).toContain("CREATE TABLE app.local_workers");
    expect(pairedLocalWorkerRegistryMigration).toContain("CREATE TABLE app.local_worker_request_nonces");
    expect(pairedLocalWorkerRegistryMigration).toContain("UNIQUE (tenant_id, key_id)");
    expect(pairedLocalWorkerRegistryMigration).toContain("UNIQUE (tenant_id, worker_id, request_id)");
    expect(pairedLocalWorkerRegistryMigration).toContain("'node_builtin_tests'");
    expect(pairedLocalWorkerRegistryMigration).toContain("status IN ('active', 'paused', 'revoked')");
  });

  it("forces RLS and limits worker registry mutation privileges", () => {
    expect(pairedLocalWorkerRegistryMigration).toContain("ENABLE ROW LEVEL SECURITY");
    expect(pairedLocalWorkerRegistryMigration).toContain("FORCE ROW LEVEL SECURITY");
    expect(pairedLocalWorkerRegistryMigration).toContain("REVOKE ALL ON app.local_workers, app.local_worker_request_nonces FROM ed_runtime");
    expect(pairedLocalWorkerRegistryMigration).toContain("GRANT UPDATE (status, last_seen_at, revoked_at) ON app.local_workers TO ed_runtime");
    expect(pairedLocalWorkerRegistryTest).toContain("has_table_privilege('ed_worker_login', 'app.local_workers', 'SELECT')");
  });

  it("records the additive migration transactionally", () => {
    expect(pairedLocalWorkerRegistryMigration).toContain("VALUES ('0018_paired_local_worker_registry')");
    expect(pairedLocalWorkerRegistryMigration.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(pairedLocalWorkerRegistryMigration).not.toMatch(/DROP\s+(TABLE|SCHEMA)|TRUNCATE\s+/i);
  });
});
