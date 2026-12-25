import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { Pool } from "@neondatabase/serverless";
import { applySqlMigrations, resolveMigrationConnectionString } from "../src/db/migration-runner.ts";

const migrationDirectory = new URL("../db/migrations/", import.meta.url);

async function loadMigrations() {
  const names = (await readdir(migrationDirectory))
    .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name))
    .sort();
  if (names.length === 0) {
    throw new Error("No numbered SQL migrations were found.");
  }
  return Promise.all(names.map(async (name) => {
    const sql = await readFile(new URL(name, migrationDirectory), "utf8");
    return {
      id: name.slice(0, -4),
      checksum: createHash("sha256").update(sql, "utf8").digest("hex"),
      sql,
    };
  }));
}

async function main() {
  const target = process.env.MIGRATION_TARGET ?? "";
  const connectionString = resolveMigrationConnectionString(process.env);
  const migrations = await loadMigrations();
  const applyRequested = process.env.APPLY_MIGRATIONS === "true";
  const acknowledgement =
    process.env.MIGRATION_ACK === "I_HAVE_VERIFIED_THE_NEON_BRANCH";
  const apply = applyRequested && acknowledgement;

  const result = await applySqlMigrations({
    connectionString,
    expectedDatabaseHost: process.env.MIGRATION_EXPECTED_DATABASE_HOST,
    target,
    apply,
    migrations,
    poolFactory: (url) =>
      new Pool({
        connectionString: url,
        max: 1,
        connectionTimeoutMillis: 5_000,
        idleTimeoutMillis: 1_000,
        allowExitOnIdle: true,
      }),
  });

  process.stdout.write(
    JSON.stringify({
      status: result.status,
      target: result.target,
      migrations: result.migrationIds,
      applied: result.status === "applied" || result.status === "already_applied",
    }) + "\n",
  );

  if (applyRequested && !acknowledgement) {
    throw new Error(
      "Migration was not applied. Set MIGRATION_ACK only after independently verifying the Neon project and branch.",
    );
  }
}

main().catch(() => {
  process.stderr.write(
    "Migration runner stopped. No credentials were printed. Check the selected non-production target and database state before retrying.\n",
  );
  process.exitCode = 1;
});
