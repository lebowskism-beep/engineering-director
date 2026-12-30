export interface MigrationClient {
  query(
    queryText: string,
    values?: unknown[],
  ): Promise<{ rows: unknown[]; rowCount: number | null }>;
  release(): void;
}

export interface MigrationPool {
  connect(): Promise<MigrationClient>;
  end(): Promise<void>;
}

export type MigrationPoolFactory = (connectionString: string) => MigrationPool;

/** Resolve the direct PostgreSQL URL exposed by supported Vercel/Neon integrations. */
export function resolveMigrationConnectionString(
  env: Record<string, string | undefined>,
): string {
  return env.MIGRATION_DATABASE_URL?.trim() || env.POSTGRES_URL_NON_POOLING?.trim() || env.DATABASE_URL_UNPOOLED?.trim() || "";
}

export interface SqlMigration {
  id: string;
  checksum: string;
  sql: string;
}

export interface ApplyMigrationsInput {
  connectionString: string;
  expectedDatabaseHost?: string;
  target: string;
  apply: boolean;
  migrations: SqlMigration[];
  poolFactory: MigrationPoolFactory;
}

export type ApplyMigrationsResult =
  | { status: "dry_run"; target: "development" | "preview"; migrationIds: string[] }
  | { status: "already_applied"; target: "development" | "preview"; migrationIds: string[] }
  | { status: "applied"; target: "development" | "preview"; migrationIds: string[] };

const MIGRATION_LOCK_CLASS = 71_204;
const MIGRATION_LOCK_ID = 1;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

function validateInput(input: ApplyMigrationsInput): "development" | "preview" {
  if (input.target !== "development" && input.target !== "preview") {
    throw new Error("Database migrations are restricted to explicitly selected development or preview targets.");
  }
  if (!input.connectionString) {
    throw new Error("MIGRATION_DATABASE_URL, POSTGRES_URL_NON_POOLING, or DATABASE_URL_UNPOOLED is required for database migrations.");
  }

  let parsed: URL;
  try {
    parsed = new URL(input.connectionString);
  } catch {
    throw new Error("The direct PostgreSQL connection URL is invalid.");
  }
  if (
    (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") ||
    !parsed.hostname ||
    !parsed.username ||
    !parsed.password ||
    parsed.hostname.toLowerCase().includes("-pooler")
  ) {
    throw new Error("Migrations require a valid direct, non-pooled PostgreSQL connection.");
  }

  const expectedDatabaseHost = input.expectedDatabaseHost?.trim().toLowerCase();
  if (!expectedDatabaseHost) {
    throw new Error("Migrations require an explicit expected database host.");
  }
  if (parsed.hostname.toLowerCase() !== expectedDatabaseHost) {
    throw new Error("The direct PostgreSQL connection host does not match the expected database host.");
  }

  if (input.migrations.length === 0) {
    throw new Error("No database migrations were supplied.");
  }
  const seen = new Set<string>();
  for (const migration of input.migrations) {
    if (!/^[a-z0-9_]{1,100}$/.test(migration.id) || seen.has(migration.id)) {
      throw new Error("Migration identifiers must be unique lowercase identifiers.");
    }
    if (!SHA256_PATTERN.test(migration.checksum)) {
      throw new Error(`Migration ${migration.id} has an invalid SHA-256 checksum.`);
    }
    if (!migration.sql.trim()) {
      throw new Error(`Migration ${migration.id} has no SQL content.`);
    }
    seen.add(migration.id);
  }

  return input.target;
}

async function readAppliedMigrations(
  client: MigrationClient,
): Promise<Array<{ migrationId: string; checksum: string | null }>> {
  const table = await client.query(
    "SELECT to_regclass('app.schema_migrations') AS table_name",
  );
  const tableName = (table.rows[0] as { table_name?: string | null } | undefined)?.table_name;
  if (!tableName) return [];

  try {
    const result = await client.query(
      `SELECT migration_id AS "migrationId", checksum
       FROM app.schema_migrations
       ORDER BY migration_id`,
    );
    return result.rows as Array<{ migrationId: string; checksum: string | null }>;
  } catch {
    throw new Error(
      "Migration metadata is incomplete. Stop and reconcile the database manually before retrying.",
    );
  }
}

async function persistChecksum(
  client: MigrationClient,
  migration: SqlMigration,
): Promise<void> {
  await client.query("BEGIN");
  try {
    await client.query(
      `ALTER TABLE app.schema_migrations
       ADD COLUMN IF NOT EXISTS checksum text
       CHECK (checksum IS NULL OR checksum ~ '^[0-9a-f]{64}$')`,
    );
    const updated = await client.query(
      `UPDATE app.schema_migrations
       SET checksum = $2
       WHERE migration_id = $1
         AND checksum IS NULL
       RETURNING migration_id`,
      [migration.id, migration.checksum],
    );
    if (updated.rowCount !== 1) {
      const existing = await client.query(
        "SELECT checksum FROM app.schema_migrations WHERE migration_id = $1",
        [migration.id],
      );
      const checksum = (existing.rows[0] as { checksum?: string | null } | undefined)?.checksum;
      if (checksum !== migration.checksum) {
        throw new Error("Migration checksum could not be recorded consistently.");
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Preserve the original migration metadata error.
    }
    throw error;
  }
}

/**
 * Applies reviewed SQL migrations under a session-level advisory lock.
 * The caller must supply an explicitly selected non-production target and
 * opt in with apply=true. This function never chooses a database target.
 */
export async function applySqlMigrations(
  input: ApplyMigrationsInput,
): Promise<ApplyMigrationsResult> {
  const target = validateInput(input);
  const migrationIds = input.migrations.map((migration) => migration.id);
  if (!input.apply) {
    return { status: "dry_run", target, migrationIds };
  }

  const pool = input.poolFactory(input.connectionString);
  let client: MigrationClient | undefined;
  let lockAcquired = false;
  try {
    client = await pool.connect();
    await client.query("SELECT pg_advisory_lock($1, $2)", [
      MIGRATION_LOCK_CLASS,
      MIGRATION_LOCK_ID,
    ]);
    lockAcquired = true;

    const applied = await readAppliedMigrations(client);
    const knownIds = new Set(migrationIds);
    if (applied.some((entry) => !knownIds.has(entry.migrationId))) {
      throw new Error("The database contains an unknown migration. Stop for manual reconciliation.");
    }

    for (const migration of input.migrations) {
      const existing = applied.find((entry) => entry.migrationId === migration.id);
      if (existing) {
        if (existing.checksum === null) {
          // Adopt a legacy migration record only after this exact migration
          // has been supplied by the current, reviewed migration bundle.
          await persistChecksum(client, migration);
          continue;
        }
        if (existing.checksum !== migration.checksum) {
          throw new Error(
            `Migration ${migration.id} is already recorded with a different checksum.`,
          );
        }
        continue;
      }

      await client.query(migration.sql);
      await client.query(
        `INSERT INTO app.schema_migrations (migration_id)
         VALUES ($1)
         ON CONFLICT (migration_id) DO NOTHING`,
        [migration.id],
      );
      await persistChecksum(client, migration);
    }

    return {
      status: applied.length === input.migrations.length ? "already_applied" : "applied",
      target,
      migrationIds,
    };
  } finally {
    if (client && lockAcquired) {
      try {
        await client.query("SELECT pg_advisory_unlock($1, $2)", [
          MIGRATION_LOCK_CLASS,
          MIGRATION_LOCK_ID,
        ]);
      } catch {
        // Closing the dedicated pool below releases the session-level lock.
      }
    }
    client?.release();
    await pool.end();
  }
}
