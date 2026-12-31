import { Pool } from "pg";
import {
  signDatabaseIdentityContext,
  type DatabaseIdentityContext,
  type SignedDatabaseContext,
} from "./signed-context.js";

export interface DatabaseTransactionClient {
  query(
    queryText: string,
    values?: unknown[],
  ): Promise<{ rows: unknown[]; rowCount: number | null }>;
  release(): void;
}

interface PoolLike {
  connect(): Promise<DatabaseTransactionClient>;
  end(): Promise<void>;
}

type PoolFactory = (connectionString: string) => PoolLike;

export interface DatabaseTransactionOptions {
  statementTimeoutMs?: number;
  lockTimeoutMs?: number;
  isolationLevel?: DatabaseIsolationLevel;
}

const DEFAULT_STATEMENT_TIMEOUT_MS = 5_000;
const DEFAULT_LOCK_TIMEOUT_MS = 1_500;
const MAX_TIMEOUT_MS = 60_000;

function validateDatabaseUrl(
  value: string | undefined,
  variableName: string,
): string {
  if (!value) {
    throw new Error(`Database is not configured: ${variableName} is missing.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`Database is not configured: ${variableName} is invalid.`);
  }
  if (
    (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") ||
    !parsed.hostname || !parsed.username || !parsed.password
  ) {
    throw new Error(`Database is not configured: ${variableName} is invalid.`);
  }
  return value;
}

export function getDatabaseConnectionString(
  env: Record<string, string | undefined> = process.env,
): string {
  return validateDatabaseUrl(env.DATABASE_URL, "DATABASE_URL");
}

/**
 * Dedicated login used only by the bounded cross-tenant Sprites termination
 * worker. Its database role has access only to the termination outbox.
 */
export function getDatabaseWorkerConnectionString(
  env: Record<string, string | undefined> = process.env,
): string {
  return validateDatabaseUrl(env.DATABASE_WORKER_URL, "DATABASE_WORKER_URL");
}

/**
 * Dedicated login for the Axiom mailbox API. It is intentionally independent
 * of DATABASE_URL and DATABASE_WORKER_URL; no credential fallback is allowed.
 */
export function getDatabaseAxiomConnectionString(
  env: Record<string, string | undefined> = process.env,
): string {
  return validateDatabaseUrl(env.DATABASE_AXIOM_URL, "DATABASE_AXIOM_URL");
}

/**
 * Dedicated database login for the Nova mailbox service. It cannot fall back
 * to the human application, worker, or Axiom runtime database credentials.
 */
export function getDatabaseNovaMailboxConnectionString(
  env: Record<string, string | undefined> = process.env,
): string {
  return validateDatabaseUrl(env.DATABASE_NOVA_MAILBOX_URL, "DATABASE_NOVA_MAILBOX_URL");
}

/** Session advisory locks require a direct, non-pooled PostgreSQL endpoint. */
export function getDatabaseDirectConnectionString(
  env: Record<string, string | undefined> = process.env,
): string {
  const connectionString = env.DATABASE_URL_UNPOOLED;
  if (!connectionString) {
    throw new Error("Database advisory locks require DATABASE_URL_UNPOOLED.");
  }
  let parsed: URL;
  try { parsed = new URL(connectionString); }
  catch { throw new Error("The direct PostgreSQL connection URL is invalid."); }
  if (
    (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") ||
    !parsed.hostname || !parsed.username || !parsed.password ||
    parsed.hostname.toLowerCase().includes("-pooler")
  ) {
    throw new Error("Database advisory locks require a valid direct, non-pooled PostgreSQL connection.");
  }
  return connectionString;
}
function validateTimeout(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > MAX_TIMEOUT_MS) {
    throw new RangeError(`${name} must be an integer between 1 and ${MAX_TIMEOUT_MS}.`);
  }
  return value;
}

/**
 * Creates a request-scoped transaction runner.
 *
 * A new single-connection pool is created for each call and closed before
 * returning. Do not retain pools or clients across Eve workflow steps.
 * The callback must perform database work only: external side effects belong
 * after a durable operation intent has committed.
 */
export type DatabaseIsolationLevel = "SERIALIZABLE" | "READ COMMITTED";

export function createDatabaseTransactionRunner(
  poolFactory: PoolFactory,
  connectionStringProvider: () => string = getDatabaseConnectionString,
  isolationLevel: DatabaseIsolationLevel = "SERIALIZABLE",
) {
  return async function withDatabaseTransaction<T>(
    work: (client: DatabaseTransactionClient) => Promise<T>,
    options: DatabaseTransactionOptions = {},
  ): Promise<T> {
    const statementTimeoutMs = validateTimeout(
      "statementTimeoutMs",
      options.statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS,
    );
    const lockTimeoutMs = validateTimeout(
      "lockTimeoutMs",
      options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS,
    );
    const transactionIsolationLevel = options.isolationLevel ?? isolationLevel;

    const connectionString = connectionStringProvider();
    const pool = poolFactory(connectionString);
    let client: DatabaseTransactionClient | undefined;
    let committed = false;
    let failed = false;

    try {
      client = await pool.connect();
      await client.query(`BEGIN ISOLATION LEVEL ${transactionIsolationLevel}`);
      await client.query("SELECT set_config('statement_timeout', $1, true)", [
        `${statementTimeoutMs}ms`,
      ]);
      await client.query("SELECT set_config('lock_timeout', $1, true)", [
        `${lockTimeoutMs}ms`,
      ]);

      const result = await work(client);
      await client.query("COMMIT");
      committed = true;
      return result;
    } catch (error) {
      failed = true;
      if (client) {
        try {
          await client.query("ROLLBACK");
        } catch {
          // Preserve the original failure. Closing the pool below is the
          // final connection cleanup attempt.
        }
      }
      throw error;
    } finally {
      client?.release();
      try {
        await pool.end();
      } catch (error) {
        // A close failure after COMMIT must not turn a committed operation
        // into an apparent failure that a durable workflow might repeat.
        if (!committed && !failed) throw error;
      }
    }
  };
}


/**
 * Installs a newly signed identity context on an existing transaction.
 *
 * This is used when a subject-only transaction resolves and verifies an
 * active tenant membership, then needs to narrow subsequent statements to
 * that tenant without opening a second transaction.
 */
export async function setDatabaseTransactionIdentityContext(
  client: DatabaseTransactionClient,
  context: DatabaseIdentityContext,
  signContext: (context: DatabaseIdentityContext) => SignedDatabaseContext =
    signDatabaseIdentityContext,
): Promise<void> {
  const signed = signContext(context);
  await client.query(
    "SELECT set_config('app.context_payload', $1, true), set_config('app.context_signature', $2, true)",
    [signed.payload, signed.signature],
  );
}

export function createDatabaseContextTransactionRunner(
  poolFactory: PoolFactory,
  signContext: (context: DatabaseIdentityContext) => SignedDatabaseContext =
    signDatabaseIdentityContext,
) {
  const run = createDatabaseTransactionRunner(poolFactory);
  return async function withDatabaseTransactionContext<T>(
    context: DatabaseIdentityContext,
    work: (client: DatabaseTransactionClient) => Promise<T>,
    options: DatabaseTransactionOptions = {},
  ): Promise<T> {
    // Sign before opening a connection so missing/invalid key configuration
    // fails without consuming a database connection.
    const signed = signContext(context);
    return run(async (client) => {
      await setDatabaseTransactionIdentityContext(client, context, () => signed);
      return work(client);
    }, options);
  };
}

const createPool: PoolFactory = (connectionString) =>
  new Pool({
    connectionString,
    max: 1,
    maxUses: 1,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 1_000,
    allowExitOnIdle: true,
  });

const runTransaction = createDatabaseTransactionRunner(createPool);
const runContextTransaction = createDatabaseContextTransactionRunner(createPool);

export const withDatabaseTransaction = runTransaction;
export const withDatabaseTransactionContext = runContextTransaction;
export const withWorkerDatabaseTransaction = createDatabaseTransactionRunner(
  createPool,
  getDatabaseWorkerConnectionString,
);

/** Runs only restricted Axiom mailbox operations as ed_axiom_login. */
export const withAxiomDatabaseTransaction = createDatabaseTransactionRunner(
  createPool,
  getDatabaseAxiomConnectionString,
  "READ COMMITTED",
);

/** Runs only Nova mailbox service functions as ed_nova_mailbox_login. */
export const withNovaMailboxDatabaseTransaction = createDatabaseTransactionRunner(
  createPool,
  getDatabaseNovaMailboxConnectionString,
  "READ COMMITTED",
);

export type AdvisoryLockResult<T> =
  | { acquired: true; value: T }
  | { acquired: false };

/**
 * Runs work while holding a PostgreSQL session advisory lock.
 * The dedicated one-connection pool is closed after the callback, ensuring
 * that a failed unlock cannot leak the lock into a reused request pool.
 */
export function createDatabaseAdvisoryLockRunner(poolFactory: PoolFactory) {
  return async function withDatabaseAdvisoryLock<T>(
    lockKey: string,
    work: () => Promise<T>,
  ): Promise<AdvisoryLockResult<T>> {
    if (lockKey.length < 1 || lockKey.length > 200) {
      throw new RangeError("lockKey must contain between 1 and 200 characters.");
    }
    const connectionString = getDatabaseDirectConnectionString();
    const pool = poolFactory(connectionString);
    let client: DatabaseTransactionClient | undefined;
    let acquired = false;
    let workFailed = false;
    let workCompleted = false;
    try {
      client = await pool.connect();
      const result = await client.query(
        "SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired",
        [lockKey],
      );
      acquired = (result.rows[0] as { acquired?: boolean } | undefined)?.acquired === true;
      if (!acquired) return { acquired: false };
      try {
        const value = await work();
        workCompleted = true;
        return { acquired: true, value };
      } catch (error) {
        workFailed = true;
        throw error;
      }
    } finally {
      if (client && acquired) {
        try {
          await client.query(
            "SELECT pg_advisory_unlock(hashtextextended($1, 0))",
            [lockKey],
          );
        } catch {
          // Closing the dedicated pool below releases any remaining session lock.
        }
      }
      client?.release();
      try {
        await pool.end();
      } catch (error) {
        if (!workFailed && !workCompleted) throw error;
      }
    }
  };
}

const runAdvisoryLock = createDatabaseAdvisoryLockRunner((connectionString) =>
  new Pool({
    connectionString,
    max: 1,
    maxUses: 1,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 1_000,
    allowExitOnIdle: true,
  }),
);

export const withDatabaseAdvisoryLock = runAdvisoryLock;
