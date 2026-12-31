import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDatabaseTransactionRunner,
  createDatabaseContextTransactionRunner,
  setDatabaseTransactionIdentityContext,
  createDatabaseAdvisoryLockRunner,
  getDatabaseConnectionString,
  getDatabaseWorkerConnectionString,
  getDatabaseAxiomConnectionString,
  getDatabaseNovaMailboxConnectionString,
  getDatabaseDirectConnectionString,
  type DatabaseTransactionClient,
} from "./transaction.js";

const connectionString = "postgresql://app:secret@localhost:5432/engineering_director";

function createHarness() {
  const client = {
    query: vi.fn(async (_query: string, _values?: unknown[]) => ({ rows: [] as unknown[], rowCount: 0 })),
    release: vi.fn(),
  };
  const pool = {
    connect: vi.fn(async () => client as unknown as DatabaseTransactionClient),
    end: vi.fn(async () => undefined),
  };
  const factory = vi.fn(() => pool);
  return { client, pool, factory };
}

describe("database connection configuration", () => {
  const original = process.env.DATABASE_URL;

  afterEach(() => {
    if (original === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = original;
  });

  it("accepts a PostgreSQL URL without exposing it in diagnostics", () => {
    expect(getDatabaseConnectionString({ DATABASE_URL: connectionString })).toBe(connectionString);
  });

  it("accepts only the dedicated worker connection variable", () => {
    expect(getDatabaseWorkerConnectionString({ DATABASE_WORKER_URL: connectionString })).toBe(connectionString);
    expect(() => getDatabaseWorkerConnectionString({})).toThrow("DATABASE_WORKER_URL is missing");
    expect(() => getDatabaseWorkerConnectionString({ DATABASE_URL: connectionString })).toThrow("DATABASE_WORKER_URL is missing");
  });

  it("accepts only the dedicated Axiom connection variable with no fallback", () => {
    expect(getDatabaseAxiomConnectionString({ DATABASE_AXIOM_URL: connectionString })).toBe(connectionString);
    expect(() => getDatabaseAxiomConnectionString({})).toThrow("DATABASE_AXIOM_URL is missing");
    expect(() => getDatabaseAxiomConnectionString({ DATABASE_URL: connectionString })).toThrow("DATABASE_AXIOM_URL is missing");
    expect(() => getDatabaseAxiomConnectionString({ DATABASE_WORKER_URL: connectionString })).toThrow("DATABASE_AXIOM_URL is missing");
  });

  it("accepts only the dedicated Nova mailbox connection variable", () => {
    expect(getDatabaseNovaMailboxConnectionString({ DATABASE_NOVA_MAILBOX_URL: connectionString })).toBe(connectionString);
    expect(() => getDatabaseNovaMailboxConnectionString({})).toThrow("DATABASE_NOVA_MAILBOX_URL is missing");
    expect(() => getDatabaseNovaMailboxConnectionString({ DATABASE_URL: connectionString })).toThrow("DATABASE_NOVA_MAILBOX_URL is missing");
    expect(() => getDatabaseNovaMailboxConnectionString({ DATABASE_AXIOM_URL: connectionString })).toThrow("DATABASE_NOVA_MAILBOX_URL is missing");
  });

  it("rejects missing and malformed connection strings", () => {
    expect(() => getDatabaseConnectionString({})).toThrow("DATABASE_URL is missing");
    expect(() => getDatabaseConnectionString({ DATABASE_URL: "not-a-url" })).toThrow(
      "DATABASE_URL is invalid",
    );
    expect(() =>
      getDatabaseConnectionString({ DATABASE_URL: "https://user:secret@example.test/db" }),
    ).toThrow("DATABASE_URL is invalid");
  });
});

describe("createDatabaseTransactionRunner", () => {
  beforeEach(() => {
    process.env.DATABASE_URL = connectionString;
  });

  afterEach(() => {
    delete process.env.DATABASE_URL;
  });

  it("can bind a transaction runner to a dedicated worker database URL", async () => {
    const { client, factory } = createHarness();
    const workerRunner = createDatabaseTransactionRunner(
      factory,
      () => getDatabaseWorkerConnectionString({ DATABASE_WORKER_URL: connectionString }),
    );
    await expect(workerRunner(async () => "worker-result")).resolves.toBe("worker-result");
    expect(factory).toHaveBeenCalledWith(connectionString);
    expect(client.query).toHaveBeenCalledWith("BEGIN ISOLATION LEVEL SERIALIZABLE");
  });

  it("uses read committed only when explicitly configured for the Axiom lock-based mailbox lane", async () => {
    const { client, factory } = createHarness();
    const runner = createDatabaseTransactionRunner(
      factory,
      () => getDatabaseAxiomConnectionString({ DATABASE_AXIOM_URL: connectionString }),
      "READ COMMITTED",
    );
    await expect(runner(async () => "axiom-result")).resolves.toBe("axiom-result");
    expect(client.query).toHaveBeenCalledWith("BEGIN ISOLATION LEVEL READ COMMITTED");
  });

  it("allows a narrowly scoped per-transaction isolation override", async () => {
    const { client, factory } = createHarness();
    const runner = createDatabaseTransactionRunner(factory);
    await expect(
      runner(async () => "revocation-result", { isolationLevel: "READ COMMITTED" }),
    ).resolves.toBe("revocation-result");
    expect(client.query).toHaveBeenCalledWith("BEGIN ISOLATION LEVEL READ COMMITTED");
  });

  it("uses a separate read committed transaction for the Nova mailbox service login", async () => {
    const { client, factory } = createHarness();
    const runner = createDatabaseTransactionRunner(
      factory,
      () => getDatabaseNovaMailboxConnectionString({ DATABASE_NOVA_MAILBOX_URL: connectionString }),
      "READ COMMITTED",
    );
    await expect(runner(async () => "nova-result")).resolves.toBe("nova-result");
    expect(factory).toHaveBeenCalledWith(connectionString);
    expect(client.query).toHaveBeenCalledWith("BEGIN ISOLATION LEVEL READ COMMITTED");
  });

  it("runs work in a bounded serializable transaction and closes the request pool", async () => {
    const { client, pool, factory } = createHarness();
    const runner = createDatabaseTransactionRunner(factory);
    const result = await runner(async () => "committed");

    expect(result).toBe("committed");
    expect(factory).toHaveBeenCalledWith(connectionString);
    expect(client.query.mock.calls).toEqual([
      ["BEGIN ISOLATION LEVEL SERIALIZABLE"],
      ["SELECT set_config('statement_timeout', $1, true)", ["5000ms"]],
      ["SELECT set_config('lock_timeout', $1, true)", ["1500ms"]],
      ["COMMIT"],
    ]);
    expect(client.release).toHaveBeenCalledOnce();
    expect(pool.end).toHaveBeenCalledOnce();
  });

  it("rolls back on work failure and preserves the original error", async () => {
    const { client, pool, factory } = createHarness();
    const runner = createDatabaseTransactionRunner(factory);
    const failure = new Error("transaction work failed");

    await expect(runner(async () => { throw failure; })).rejects.toBe(failure);
    expect(client.query).toHaveBeenLastCalledWith("ROLLBACK");
    expect(client.release).toHaveBeenCalledOnce();
    expect(pool.end).toHaveBeenCalledOnce();
  });

  it("closes the pool if acquiring a client fails", async () => {
    const { pool, factory } = createHarness();
    pool.connect.mockRejectedValue(new Error("connection failed"));
    const runner = createDatabaseTransactionRunner(factory);

    await expect(runner(async () => "unreachable")).rejects.toThrow("connection failed");
    expect(pool.end).toHaveBeenCalledOnce();
  });

  it("does not report a committed transaction as failed when pool cleanup fails", async () => {
    const { pool, factory } = createHarness();
    pool.end.mockRejectedValue(new Error("pool close failed"));
    const runner = createDatabaseTransactionRunner(factory);

    await expect(runner(async () => "committed")).resolves.toBe("committed");
  });

  it("preserves the work error if rollback and pool cleanup also fail", async () => {
    const { client, pool, factory } = createHarness();
    client.query.mockImplementation(async (query) => {
      if (query === "ROLLBACK") throw new Error("rollback failed");
      return { rows: [], rowCount: 0 };
    });
    pool.end.mockRejectedValue(new Error("pool close failed"));
    const runner = createDatabaseTransactionRunner(factory);
    const failure = new Error("original work failure");

    await expect(runner(async () => { throw failure; })).rejects.toBe(failure);
    expect(client.release).toHaveBeenCalledOnce();
    expect(pool.end).toHaveBeenCalledOnce();
  });

  it("rejects invalid timeout settings before opening a connection", async () => {
    const { factory } = createHarness();
    const runner = createDatabaseTransactionRunner(factory);

    await expect(
      runner(async () => "unreachable", { lockTimeoutMs: 0 }),
    ).rejects.toThrow("lockTimeoutMs");
    expect(factory).not.toHaveBeenCalled();
  });
});


describe("setDatabaseTransactionIdentityContext", () => {
  it("replaces the transaction-local signed context without opening another transaction", async () => {
    const { client } = createHarness();
    const context = { kind: "tenant" as const, userSubject: "subject-a", tenantId: "10000000-0000-4000-8000-000000000001" };
    const signed = { payload: '{"kind":"tenant"}', signature: "b".repeat(64) };
    const signer = vi.fn(() => signed);

    await setDatabaseTransactionIdentityContext(client, context, signer);

    expect(signer).toHaveBeenCalledWith(context);
    expect(client.query).toHaveBeenCalledOnce();
    expect(client.query).toHaveBeenCalledWith(
      "SELECT set_config('app.context_payload', $1, true), set_config('app.context_signature', $2, true)",
      [signed.payload, signed.signature],
    );
  });

  it("does not issue SQL when the replacement context cannot be signed", async () => {
    const { client } = createHarness();
    const failure = new Error("signing configuration unavailable");
    const signer = vi.fn(() => { throw failure; });

    await expect(
      setDatabaseTransactionIdentityContext(
        client,
        { kind: "subject", userSubject: "subject-a" },
        signer,
      ),
    ).rejects.toBe(failure);
    expect(client.query).not.toHaveBeenCalled();
  });
});

describe("createDatabaseContextTransactionRunner", () => {
  beforeEach(() => { process.env.DATABASE_URL = connectionString; });
  afterEach(() => { delete process.env.DATABASE_URL; });

  it("sets the signed identity context transaction-locally before protected work", async () => {
    const { client, factory } = createHarness();
    const signer = vi.fn(() => ({
      payload: '{"v":"1","sub":"subject-a"}',
      signature: "a".repeat(64),
    }));
    const runner = createDatabaseContextTransactionRunner(factory, signer);
    const context = {
      kind: "tenant" as const,
      userSubject: "subject-a",
      tenantId: "10000000-0000-4000-8000-000000000001",
    };
    const work = vi.fn(async () => "protected-result");

    await expect(runner(context, work)).resolves.toBe("protected-result");

    expect(signer).toHaveBeenCalledWith(context);
    expect(client.query.mock.calls).toEqual([
      ["BEGIN ISOLATION LEVEL SERIALIZABLE"],
      ["SELECT set_config('statement_timeout', $1, true)", ["5000ms"]],
      ["SELECT set_config('lock_timeout', $1, true)", ["1500ms"]],
      [
        "SELECT set_config('app.context_payload', $1, true), set_config('app.context_signature', $2, true)",
        ['{"v":"1","sub":"subject-a"}', "a".repeat(64)],
      ],
      ["COMMIT"],
    ]);
    expect(work).toHaveBeenCalledOnce();
  });

  it("fails before opening a connection when signing configuration is unavailable", async () => {
    const { factory } = createHarness();
    const failure = new Error("signing configuration unavailable");
    const signer = vi.fn(() => { throw failure; });
    const runner = createDatabaseContextTransactionRunner(factory, signer);

    await expect(
      runner(
        { kind: "subject", userSubject: "subject-a" },
        async () => "unreachable",
      ),
    ).rejects.toBe(failure);
    expect(factory).not.toHaveBeenCalled();
  });
});

describe("createDatabaseAdvisoryLockRunner", () => {
  beforeEach(() => { process.env.DATABASE_URL_UNPOOLED = connectionString; });
  afterEach(() => { delete process.env.DATABASE_URL_UNPOOLED; });

  it("holds a tenant-scoped session lock for work and releases it", async () => {
    const { client, pool, factory } = createHarness();
    client.query.mockImplementation(async (query) => ({ rows: query.includes("pg_try_advisory_lock") ? [{ acquired: true }] : [], rowCount: 1 }));
    const runner = createDatabaseAdvisoryLockRunner(factory);
    const work = vi.fn(async () => "analysis");
    await expect(runner("vision:tenant:a", work)).resolves.toEqual({ acquired: true, value: "analysis" });
    expect(work).toHaveBeenCalledOnce();
    expect(client.query).toHaveBeenLastCalledWith("SELECT pg_advisory_unlock(hashtextextended($1, 0))", ["vision:tenant:a"]);
    expect(client.release).toHaveBeenCalledOnce();
    expect(pool.end).toHaveBeenCalledOnce();
  });

  it("does not execute work when the lock is already held", async () => {
    const { client, pool, factory } = createHarness();
    const runner = createDatabaseAdvisoryLockRunner(factory);
    const work = vi.fn(async () => "unreachable");
    await expect(runner("vision:tenant:a", work)).resolves.toEqual({ acquired: false });
    expect(work).not.toHaveBeenCalled();
    expect(client.query).toHaveBeenCalledOnce();
    expect(pool.end).toHaveBeenCalledOnce();
  });

  it("releases the lock when work throws", async () => {
    const { client, factory } = createHarness();
    client.query.mockImplementation(async (query) => ({ rows: query.includes("pg_try_advisory_lock") ? [{ acquired: true }] : [], rowCount: 1 }));
    const runner = createDatabaseAdvisoryLockRunner(factory);
    const failure = new Error("inference failed");
    await expect(runner("vision:tenant:a", async () => { throw failure; })).rejects.toBe(failure);
    expect(client.query).toHaveBeenLastCalledWith("SELECT pg_advisory_unlock(hashtextextended($1, 0))", ["vision:tenant:a"]);
  });

  it("does not discard completed work if pool cleanup reports an error", async () => {
    const { client, pool, factory } = createHarness();
    client.query.mockImplementation(async (query) => ({ rows: query.includes("pg_try_advisory_lock") ? [{ acquired: true }] : [], rowCount: 1 }));
    pool.end.mockRejectedValue(new Error("pool close failed"));
    const runner = createDatabaseAdvisoryLockRunner(factory);
    await expect(runner("vision:tenant:a", async () => "analysis")).resolves.toEqual({ acquired: true, value: "analysis" });
  });

  it("rejects invalid lock keys before opening a connection", async () => {
    const { factory } = createHarness();
    const runner = createDatabaseAdvisoryLockRunner(factory);
    await expect(runner("", async () => undefined)).rejects.toThrow("lockKey");
    expect(factory).not.toHaveBeenCalled();
  });
});

describe("direct database connection configuration", () => {
  it("requires an explicitly configured non-pooled endpoint for session locks", () => {
    expect(getDatabaseDirectConnectionString({ DATABASE_URL_UNPOOLED: connectionString })).toBe(connectionString);
    expect(() => getDatabaseDirectConnectionString({ DATABASE_URL: connectionString })).toThrow("DATABASE_URL_UNPOOLED");
    expect(() => getDatabaseDirectConnectionString({ DATABASE_URL_UNPOOLED: "postgresql://app:secret@host-pooler.example/db" })).toThrow("direct, non-pooled");
  });
});
