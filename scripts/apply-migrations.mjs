import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Pool } from "@neondatabase/serverless";
import { applySqlMigrations } from "../src/db/migration-runner.ts";

const migrationId = "0001_application_foundation";
const migrationUrl = new URL("../db/migrations/0001_application_foundation.sql", import.meta.url);

async function main() {
  const target = process.env.MIGRATION_TARGET ?? "";
  const connectionString = process.env.POSTGRES_URL_NON_POOLING ?? "";
  const sql = await readFile(migrationUrl, "utf8");
  const checksum = createHash("sha256").update(sql, "utf8").digest("hex");
  const applyRequested = process.env.APPLY_MIGRATIONS === "true";
  const acknowledgement =
    process.env.MIGRATION_ACK === "I_HAVE_VERIFIED_THE_NEON_BRANCH";
  const apply = applyRequested && acknowledgement;

  const result = await applySqlMigrations({
    connectionString,
    target,
    apply,
    migrations: [{ id: migrationId, checksum, sql }],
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
