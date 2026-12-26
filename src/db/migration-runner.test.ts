import { describe, expect, it, vi } from "vitest";
import {
  applySqlMigrations,
  resolveMigrationConnectionString,
  type MigrationClient,
  type MigrationPool,
  type SqlMigration,
} from "./migration-runner.js";

const connectionString =
  "postgresql://migration:secret@ep-example.neon.tech/engineering_director?sslmode=require";
const migration: SqlMigration = {
  id: "0001_application_foundation",
  checksum: "a".repeat(64),
  sql: "BEGIN; CREATE SCHEMA app; COMMIT;",
};

function createHarness(
  responses: Array<{ rows?: unknown[]; rowCount?: number | null }> = [],
) {
  const queue = [...responses];
  const client = {
    query: vi.fn(async (queryText: string, _values?: unknown[]) => {
      if (queryText === migration.sql) return { rows: [], rowCount: null };
      const next = queue.shift();
      if (!next) throw new Error(`Unexpected query: ${queryText}`);
      return { rows: next.rows ?? [], rowCount: next.rowCount ?? 0 };
    }),
    release: vi.fn(),
  };
  const pool = {
    connect: vi.fn(async () => client as unknown as MigrationClient),
    end: vi.fn(async () => undefined),
  };
  const poolFactory = vi.fn(() => pool as unknown as MigrationPool);
  return { client, pool, poolFactory };
}

describe("guarded SQL migration runner", () => {
  it("prefers the dedicated migration-only URL, then the direct Neon integration URL", () => {
    expect(resolveMigrationConnectionString({
      MIGRATION_DATABASE_URL: "postgresql://migration-only:secret@db.example/neondb",
      POSTGRES_URL_NON_POOLING: "postgresql://explicit:secret@db.example/neondb",
      DATABASE_URL_UNPOOLED: "postgresql://integration:secret@db.example/neondb",
    })).toBe("postgresql://migration-only:secret@db.example/neondb");
    expect(resolveMigrationConnectionString({
      POSTGRES_URL_NON_POOLING: "postgresql://explicit:secret@db.example/neondb",
      DATABASE_URL_UNPOOLED: "postgresql://integration:secret@db.example/neondb",
    })).toBe("postgresql://explicit:secret@db.example/neondb");
    expect(resolveMigrationConnectionString({
      DATABASE_URL_UNPOOLED: " postgresql://integration:secret@db.example/neondb ",
    })).toBe("postgresql://integration:secret@db.example/neondb");
    expect(resolveMigrationConnectionString({})).toBe("");
  });

  it("refuses production before opening a database connection", async () => {
    const { poolFactory } = createHarness();
    await expect(
      applySqlMigrations({
        connectionString,
        target: "production",
        apply: true,
        migrations: [migration],
        poolFactory,
      }),
    ).rejects.toThrow("restricted");
    expect(poolFactory).not.toHaveBeenCalled();
  });

  it("returns a dry-run plan without opening a connection", async () => {
    const { poolFactory } = createHarness();
    await expect(
      applySqlMigrations({
        connectionString,
        target: "preview",
        expectedDatabaseHost: new URL(connectionString).hostname,
        apply: false,
        migrations: [migration],
        poolFactory,
      }),
    ).resolves.toEqual({
      status: "dry_run",
      target: "preview",
      migrationIds: [migration.id],
    });
    expect(poolFactory).not.toHaveBeenCalled();
  });

  it("requires an expected database host for Preview migrations", async () => {
    const { poolFactory } = createHarness();
    await expect(
      applySqlMigrations({
        connectionString,
        target: "preview",
        apply: true,
        migrations: [migration],
        poolFactory,
      }),
    ).rejects.toThrow("explicit expected database host");
    expect(poolFactory).not.toHaveBeenCalled();
  });

  it("rejects a Preview connection whose host differs from the pinned endpoint", async () => {
    const { poolFactory } = createHarness();
    await expect(
      applySqlMigrations({
        connectionString,
        target: "preview",
        expectedDatabaseHost: "different.neon.tech",
        apply: true,
        migrations: [migration],
        poolFactory,
      }),
    ).rejects.toThrow("does not match the expected database host");
    expect(poolFactory).not.toHaveBeenCalled();
  });

  it("rejects pooled endpoints for migration execution", async () => {
    const { poolFactory } = createHarness();
    await expect(
      applySqlMigrations({
        connectionString:
          "postgresql://migration:secret@ep-example-pooler.neon.tech/db",
        target: "preview",
        expectedDatabaseHost: "ep-example-pooler.neon.tech",
        apply: true,
        migrations: [migration],
        poolFactory,
      }),
    ).rejects.toThrow("direct, non-pooled");
    expect(poolFactory).not.toHaveBeenCalled();
  });

  it("applies an unapplied migration under an advisory lock and records its checksum", async () => {
    const { client, pool, poolFactory } = createHarness([
      { rows: [], rowCount: null }, // advisory lock
      { rows: [{ table_name: null }] },
      { rows: [], rowCount: 1 }, // ensure migration record exists
      { rows: [], rowCount: null }, // BEGIN
      { rows: [], rowCount: null }, // ALTER TABLE
      { rows: [], rowCount: 1 }, // checksum update
      { rows: [], rowCount: null }, // COMMIT
      { rows: [{ pg_advisory_unlock: true }], rowCount: 1 },
    ]);

    await expect(
      applySqlMigrations({
        connectionString,
        target: "preview",
        expectedDatabaseHost: new URL(connectionString).hostname,
        apply: true,
        migrations: [migration],
        poolFactory,
      }),
    ).resolves.toEqual({
      status: "applied",
      target: "preview",
      migrationIds: [migration.id],
    });

    expect(client.query.mock.calls[0]?.[0]).toContain("pg_advisory_lock");
    expect(client.query).toHaveBeenCalledWith(migration.sql);
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO app.schema_migrations"),
      [migration.id],
    );
    expect(client.query.mock.calls.some(([sql]) => String(sql).includes("ADD COLUMN IF NOT EXISTS checksum"))).toBe(true);
    expect(client.query.mock.calls.some(([sql, values]) =>
      String(sql).includes("SET checksum = $2") &&
      JSON.stringify(values) === JSON.stringify([migration.id, migration.checksum]),
    )).toBe(true);
    expect(client.query.mock.calls.at(-1)?.[0]).toContain("pg_advisory_unlock");
    expect(client.release).toHaveBeenCalledOnce();
    expect(pool.end).toHaveBeenCalledOnce();
  });

  it("does not rerun a migration whose checksum is already recorded", async () => {
    const { client, poolFactory } = createHarness([
      { rows: [], rowCount: null },
      { rows: [{ table_name: "app.schema_migrations" }] },
      { rows: [{ migrationId: migration.id, checksum: migration.checksum }] },
      { rows: [{ pg_advisory_unlock: true }], rowCount: 1 },
    ]);

    await expect(
      applySqlMigrations({
        connectionString,
        expectedDatabaseHost: new URL(connectionString).hostname,
        target: "development",
        apply: true,
        migrations: [migration],
        poolFactory,
      }),
    ).resolves.toMatchObject({ status: "already_applied" });
    expect(client.query).not.toHaveBeenCalledWith(migration.sql);
  });

  it("backfills a missing checksum for an existing legacy migration without rerunning its SQL", async () => {
    const { client, poolFactory } = createHarness([
      { rows: [], rowCount: null }, // advisory lock
      { rows: [{ table_name: "app.schema_migrations" }] },
      { rows: [{ migrationId: migration.id, checksum: null }] },
      { rows: [], rowCount: null }, // BEGIN
      { rows: [], rowCount: null }, // ALTER TABLE
      { rows: [], rowCount: 1 }, // checksum update
      { rows: [], rowCount: null }, // COMMIT
      { rows: [{ pg_advisory_unlock: true }], rowCount: 1 },
    ]);

    await expect(
      applySqlMigrations({
        connectionString,
        target: "preview",
        expectedDatabaseHost: new URL(connectionString).hostname,
        apply: true,
        migrations: [migration],
        poolFactory,
      }),
    ).resolves.toMatchObject({ status: "already_applied" });
    expect(client.query).not.toHaveBeenCalledWith(migration.sql);
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining("SET checksum = $2"),
      [migration.id, migration.checksum],
    );
  });

  it("fails closed when an applied migration checksum differs", async () => {
    const { client, poolFactory } = createHarness([
      { rows: [], rowCount: null },
      { rows: [{ table_name: "app.schema_migrations" }] },
      { rows: [{ migrationId: migration.id, checksum: "b".repeat(64) }] },
      { rows: [{ pg_advisory_unlock: true }], rowCount: 1 },
    ]);

    await expect(
      applySqlMigrations({
        connectionString,
        target: "preview",
        expectedDatabaseHost: new URL(connectionString).hostname,
        apply: true,
        migrations: [migration],
        poolFactory,
      }),
    ).rejects.toThrow("already recorded with a different checksum");
    expect(client.query).not.toHaveBeenCalledWith(migration.sql);
  });

  it("fails closed when the database contains an unknown migration", async () => {
    const { client, poolFactory } = createHarness([
      { rows: [], rowCount: null },
      { rows: [{ table_name: "app.schema_migrations" }] },
      { rows: [{ migrationId: "0099_unknown", checksum: "c".repeat(64) }] },
      { rows: [{ pg_advisory_unlock: true }], rowCount: 1 },
    ]);

    await expect(
      applySqlMigrations({
        connectionString,
        target: "preview",
        expectedDatabaseHost: new URL(connectionString).hostname,
        apply: true,
        migrations: [migration],
        poolFactory,
      }),
    ).rejects.toThrow("unknown migration");
    expect(client.query).not.toHaveBeenCalledWith(migration.sql);
  });

  it("releases the advisory lock and connection after migration failure", async () => {
    const { client, pool, poolFactory } = createHarness([
      { rows: [{ table_name: null }] },
    ]);
    client.query.mockImplementation(async (queryText) => {
      if (queryText.includes("pg_advisory_lock")) return { rows: [], rowCount: null };
      if (queryText.includes("to_regclass")) return { rows: [{ table_name: null }], rowCount: 1 };
      if (queryText === migration.sql) throw new Error("migration failed");
      if (queryText.includes("pg_advisory_unlock")) return { rows: [{ pg_advisory_unlock: true }], rowCount: 1 };
      throw new Error(`Unexpected query: ${queryText}`);
    });

    await expect(
      applySqlMigrations({
        connectionString,
        target: "preview",
        expectedDatabaseHost: new URL(connectionString).hostname,
        apply: true,
        migrations: [migration],
        poolFactory,
      }),
    ).rejects.toThrow("migration failed");
    expect(client.query.mock.calls.at(-1)?.[0]).toContain("pg_advisory_unlock");
    expect(client.release).toHaveBeenCalledOnce();
    expect(pool.end).toHaveBeenCalledOnce();
  });
});
