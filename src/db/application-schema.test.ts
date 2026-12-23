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

const spritesExecTerminationOutboxMigration = readFileSync(
  new URL("../../db/migrations/0009_sprites_exec_termination_outbox.sql", import.meta.url),
  "utf8",
);

const unrealBridgeSecurityMigration = readFileSync(
  new URL("../../db/migrations/0010_unreal_bridge_security.sql", import.meta.url),
  "utf8",
);

const unrealBridgeDeviceDisplayNameMigration = readFileSync(
  new URL("../../db/migrations/0012_unreal_bridge_device_display_name.sql", import.meta.url),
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

describe("Unreal bridge security migration contract", () => {
  it("stores only device public keys and binds devices to active tenant identities", () => {
    expect(unrealBridgeSecurityMigration).toContain("CREATE TABLE app.unreal_bridge_devices");
    expect(unrealBridgeSecurityMigration).toContain("public_key_pem text NOT NULL");
    expect(unrealBridgeSecurityMigration).toContain("FOREIGN KEY (tenant_id, user_subject)");
    expect(unrealBridgeSecurityMigration).not.toContain("private_key_pem");
  });

  it("scopes project registrations and grants to the same tenant and device", () => {
    expect(unrealBridgeSecurityMigration).toContain("CREATE TABLE app.unreal_bridge_projects");
    expect(unrealBridgeSecurityMigration).toContain("FOREIGN KEY (tenant_id, device_id)");
    expect(unrealBridgeSecurityMigration).toContain("CREATE TABLE app.unreal_bridge_project_grants");
    expect(unrealBridgeSecurityMigration).toContain("FOREIGN KEY (tenant_id, project_id, device_id)");
    expect(unrealBridgeSecurityMigration).toContain("'project:discover'");
    expect(unrealBridgeSecurityMigration).toContain("'unreal:editor'");
  });

  it("enforces durable device-scoped nonce uniqueness", () => {
    expect(unrealBridgeSecurityMigration).toContain("CREATE TABLE app.unreal_bridge_request_nonces");
    expect(unrealBridgeSecurityMigration).toContain("PRIMARY KEY (device_id, nonce)");
    expect(unrealBridgeSecurityMigration).toContain("VALUES ('0010_unreal_bridge_security')");
    expect(unrealBridgeSecurityMigration.trimEnd().endsWith("COMMIT;")).toBe(true);
  });
});


describe("Unreal bridge device display-name migration contract", () => {
  it("adds a bounded non-empty display name with a legacy-safe default", () => {
    expect(unrealBridgeDeviceDisplayNameMigration).toContain("ALTER TABLE app.unreal_bridge_devices");
    expect(unrealBridgeDeviceDisplayNameMigration).toContain("ADD COLUMN display_name text NOT NULL DEFAULT 'Unreal companion'");
    expect(unrealBridgeDeviceDisplayNameMigration).toContain("CHECK (length(display_name) BETWEEN 1 AND 80)");
    expect(unrealBridgeDeviceDisplayNameMigration).toContain("VALUES ('0012_unreal_bridge_device_display_name')");
    expect(unrealBridgeDeviceDisplayNameMigration.trimEnd().endsWith("COMMIT;")).toBe(true);
  });
});
