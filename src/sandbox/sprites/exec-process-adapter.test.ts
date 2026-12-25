import { describe, expect, it, vi } from "vitest";
import { SpritesExecRegistryError } from "../../db/sprites-exec-registry.js";
import type { DatabaseTransactionClient } from "../../db/transaction.js";
import {
  createSpritesExecProcessAdapter,
  type SpritesExecTransactionRunner,
  type SpritesExecSocket,
  type SpritesExecSocketEventOrClose,
} from "./exec-process-adapter.js";

const identity = {
  id: "30000000-0000-4000-8000-000000000003",
  tenantId: "10000000-0000-4000-8000-000000000001",
  eveSessionId: "eve-session-abc",
  providerProcessId: "20000000-0000-4000-8000-000000000002",
  spriteId: "sprite-abc",
  spriteName: `ed-${"a".repeat(40)}`,
  externalGroupId: "engineering-director:test",
};

function registryFixture(existing = false) {
  const state: Record<string, unknown> = {
    ...identity,
    eveCallId: null,
    payloadHash: null,
    execSessionId: null,
    state: "starting",
    outputOffset: "0",
    version: "0",
    attachOwner: null,
    attachLeaseExpiresAt: null,
    exitCode: null,
    errorCode: null,
  };
  const queries: string[] = [];
  const chunks: Array<{ sequence: string; startOffset: string; endOffset: string; channel: string; bytes: Uint8Array }> = [];
  let termination: Record<string, unknown> | null = null;
  const query = vi.fn(async (sql: string, values: unknown[] = []) => {
    queries.push(sql);
    if (sql.includes("INSERT INTO app.sprites_exec_termination_outbox")) {
      if (termination) return { rows: [], rowCount: 0 };
      termination = {
        id: "40000000-0000-4000-8000-000000000004",
        tenantId: identity.tenantId,
        processId: identity.id,
        spriteName: identity.spriteName,
        execSessionId: state.execSessionId,
        status: "pending",
        attempts: 0,
        leaseToken: null,
        leaseOwner: null,
      };
      return { rows: [{ id: termination.id }], rowCount: 1 };
    }
    if (sql.includes("WITH candidate AS") && sql.includes("sprites_exec_termination_outbox")) {
      if (!termination || termination.status === "resolved" || termination.status === "leased") {
        return { rows: [], rowCount: 0 };
      }
      termination.status = "leased";
      termination.attempts = Number(termination.attempts) + 1;
      termination.leaseOwner = values[0];
      termination.leaseToken = "50000000-0000-4000-8000-000000000005";
      return {
        rows: [{
          id: termination.id,
          tenantId: termination.tenantId,
          processId: termination.processId,
          spriteName: termination.spriteName,
          execSessionId: termination.execSessionId,
          attempts: termination.attempts,
          leaseOwner: termination.leaseOwner,
          leaseToken: termination.leaseToken,
        }],
        rowCount: 1,
      };
    }
    if (sql.includes("UPDATE app.sprites_exec_termination_outbox") && sql.includes("SET status = 'resolved'")) {
      if (!termination || termination.leaseToken !== values[2]) return { rows: [], rowCount: 0 };
      termination.status = "resolved";
      termination.leaseToken = null;
      termination.leaseOwner = null;
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("UPDATE app.sprites_exec_termination_outbox") && sql.includes("SET status = 'pending'")) {
      if (!termination || termination.leaseToken !== values[2]) return { rows: [], rowCount: 0 };
      termination.status = "pending";
      termination.leaseToken = null;
      termination.leaseOwner = null;
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("INSERT INTO app.sprites_exec_processes")) {
      return existing
        ? { rows: [], rowCount: 0 }
        : { rows: [{ ...state }], rowCount: 1 };
    }
    if (sql.includes("SELECT") && sql.includes("FROM app.sprites_exec_processes")) {
      return { rows: [{ ...state }], rowCount: 1 };
    }
    if (sql.includes("SET exec_session_id")) {
      state.execSessionId = values[3];
      state.state = "running";
      state.version = String(Number(state.version) + 1);
      return { rows: [{ ...state }], rowCount: 1 };
    }
    if (sql.includes("SET attach_owner")) {
      if (
        typeof state.attachLeaseExpiresAt === "string" &&
        Date.parse(state.attachLeaseExpiresAt) > Date.now()
      ) {
        return { rows: [], rowCount: 0 };
      }
      state.attachOwner = values[3];
      state.attachLeaseExpiresAt = new Date(Date.now() + Number(values[4])).toISOString();
      state.version = String(Number(state.version) + 1);
      return { rows: [{ ...state }], rowCount: 1 };
    }
    if (sql.includes("SET attach_lease_expires_at")) {
      state.attachLeaseExpiresAt = new Date(Date.now() + Number(values[4])).toISOString();
      state.version = String(Number(state.version) + 1);
      return { rows: [{ ...state }], rowCount: 1 };
    }
    if (sql.includes("SET output_offset")) {
      state.outputOffset = String(values[5]);
      state.version = String(Number(state.version) + 1);
      return { rows: [{ ...state }], rowCount: 1 };
    }
    if (sql.includes("INSERT INTO app.sprites_exec_output_chunks")) {
      chunks.push({
        sequence: String(values[3]),
        startOffset: String(values[4]),
        endOffset: String(values[5]),
        channel: String(values[6]),
        bytes: new Uint8Array(values[7] as Uint8Array),
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("FROM app.sprites_exec_output_chunks")) {
      const fromOffset = Number(values[3]);
      const limit = Number(values[4]);
      const page = chunks
        .filter((chunk) => Number(chunk.startOffset) >= fromOffset)
        .sort((left, right) => Number(left.startOffset) - Number(right.startOffset))
        .slice(0, limit)
        .map((chunk) => ({
          sequence: chunk.sequence,
          startOffset: chunk.startOffset,
          endOffset: chunk.endOffset,
          channel: chunk.channel,
          bytes: chunk.bytes,
        }));
      return { rows: page, rowCount: page.length };
    }
    if (sql.includes("SET lifecycle_state = $6")) {
      state.state = values[5];
      state.exitCode = values[6] ?? null;
      state.errorCode = values[7] ?? null;
      state.attachOwner = null;
      state.attachLeaseExpiresAt = null;
      state.version = String(Number(state.version) + 1);
      return { rows: [{ ...state }], rowCount: 1 };
    }
    if (sql.includes("SET lifecycle_state = $4")) {
      state.state = values[3];
      state.errorCode = values[4] ?? null;
      state.version = String(Number(state.version) + 1);
      return { rows: [{ ...state }], rowCount: 1 };
    }
    throw new Error(`Unexpected registry query: ${sql}`);
  });
  const client = { query, release: vi.fn() } as unknown as DatabaseTransactionClient;
  return {
    state,
    queries,
    chunks,
    get termination() { return termination; },
    withTransaction: async <T>(work: (db: DatabaseTransactionClient) => Promise<T>) => {
      const stateBefore = { ...state };
      const chunksBefore = chunks.map((chunk) => ({ ...chunk, bytes: chunk.bytes.slice() }));
      const terminationBefore = termination ? { ...termination } : null;
      try {
        return await work(client);
      } catch (error) {
        Object.assign(state, stateBefore);
        chunks.splice(0, chunks.length, ...chunksBefore);
        termination = terminationBefore;
        throw error;
      }
    },
  };
}

function socket(events: SpritesExecSocketEventOrClose[]): SpritesExecSocket {
  return {
    events: (async function* () {
      for (const event of events) yield event;
    })(),
    send: vi.fn(),
    close: vi.fn(),
  };
}

async function readBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  while (true) {
    const result = await reader.read();
    if (result.done) break;
    chunks.push(result.value);
  }
  const length = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

const sessionInfo = (id = "remote-exec-1") => ({
  type: "message" as const,
  data: JSON.stringify({ type: "session_info", session_id: id, tty: false }),
});
const binary = (bytes: number[]) => ({ type: "message" as const, data: Uint8Array.from(bytes) });

describe("Sprites exec process adapter", () => {
  it("persists the remote session, streams raw bytes, advances offsets, and records exit", async () => {
    const db = registryFixture();
    const connection = socket([
      sessionInfo(),
      binary([1, 0, 255, 65]),
      binary([2, 195, 40]),
      binary([3, 7]),
    ]);
    const connector = {
      connect: vi.fn(async () => connection),
      kill: vi.fn(async () => undefined),
    };
    const adapter = createSpritesExecProcessAdapter({
      connector,
      withTransaction: db.withTransaction,
      workerId: "worker-a",
    });

    const process = await adapter.spawn({
      identity,
      command: "printf test",
      workingDirectory: "/workspace",
    });
    const exit = await process.wait();
    const stdout = await readBytes(process.stdout);
    const stderr = await readBytes(process.stderr);

    expect(exit).toEqual({ exitCode: 7 });
    expect(stdout).toEqual(Uint8Array.of(0, 255, 65));
    expect(stderr).toEqual(Uint8Array.of(195, 40));
    expect(db.state.outputOffset).toBe("5");
    expect(db.chunks.map((chunk) => [chunk.startOffset, chunk.endOffset, chunk.channel]))
      .toEqual([["0", "3", "stdout"], ["3", "5", "stderr"]]);
    expect(db.state.state).toBe("exited");
    expect(db.state.exitCode).toBe(7);
    expect(connector.connect).toHaveBeenCalledWith(expect.objectContaining({
      spriteName: identity.spriteName,
      command: "printf test",
      workingDirectory: "/workspace",
    }));
    expect(connection.send).toHaveBeenCalledWith(Uint8Array.of(4));
  });

  it("reattaches after a transient close from the committed combined output offset", async () => {
    const db = registryFixture();
    const first = socket([
      sessionInfo(),
      binary([1, 65, 66]),
      { type: "close", code: 1013, reason: "temporary disconnect" },
    ]);
    const second = socket([
      sessionInfo(),
      binary([2, 67]),
      binary([3, 0]),
    ]);
    const connector = {
      connect: vi.fn()
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(second),
      kill: vi.fn(async () => undefined),
    };
    const adapter = createSpritesExecProcessAdapter({
      connector,
      withTransaction: db.withTransaction,
      workerId: "worker-a",
      heartbeatIntervalMs: 500,
    });

    const process = await adapter.spawn({
      identity,
      command: "printf abc",
      workingDirectory: "/workspace",
    });
    const exit = await process.wait();
    const stdout = await readBytes(process.stdout);
    const stderr = await readBytes(process.stderr);

    expect(exit).toEqual({ exitCode: 0 });
    expect(stdout).toEqual(Uint8Array.of(65, 66));
    expect(stderr).toEqual(Uint8Array.of(67));
    expect(connector.connect).toHaveBeenCalledTimes(2);
    expect(connector.connect.mock.calls[1]?.[0]).toMatchObject({
      sessionId: "remote-exec-1",
      outputOffset: 2,
    });
    expect(db.state.outputOffset).toBe("3");
    expect(db.state.state).toBe("exited");
  });

  it("does not spawn a provider process twice for the same idempotency key", async () => {
    const db = registryFixture(true);
    const connector = {
      connect: vi.fn(async () => socket([sessionInfo()])),
      kill: vi.fn(async () => undefined),
    };
    const adapter = createSpritesExecProcessAdapter({
      connector,
      withTransaction: db.withTransaction,
      workerId: "worker-a",
    });

    await expect(adapter.spawn({
      identity,
      command: "false",
      workingDirectory: "/workspace",
    })).rejects.toMatchObject({ code: "already_exists" });
    expect(connector.connect).not.toHaveBeenCalled();
  });

  it("signals remote termination on abort without reusing the aborted signal", async () => {
    const db = registryFixture();
    let releaseClose!: (event: SpritesExecSocketEventOrClose) => void;
    const closeEvent = new Promise<SpritesExecSocketEventOrClose>((resolve) => {
      releaseClose = resolve;
    });
    const firstSocket: SpritesExecSocket = {
      events: (async function* () {
        yield sessionInfo();
        yield await closeEvent;
      })(),
      send: vi.fn(),
      close: vi.fn(),
    };
    const connector = {
      connect: vi.fn()
        .mockResolvedValueOnce(firstSocket)
        .mockRejectedValueOnce(new Error("reconnect stopped by test")),
      kill: vi.fn(async () => {
        releaseClose({ type: "close", code: 1013, reason: "killed" });
      }),
    };
    const adapter = createSpritesExecProcessAdapter({
      connector,
      withTransaction: db.withTransaction,
      workerId: "worker-a",
    });

    const controller = new AbortController();
    const process = await adapter.spawn({
      identity,
      command: "sleep 60",
      workingDirectory: "/workspace",
      signal: controller.signal,
    });
    controller.abort();
    await expect(process.wait()).rejects.toMatchObject({ name: "AbortError" });
    expect(connector.kill).toHaveBeenCalledWith({
      spriteName: identity.spriteName,
      sessionId: "remote-exec-1",
    });
    expect(db.state.state).toBe("cancelled");
  });


  it("renews the attachment lease while output backpressure blocks the socket pump", async () => {
    const db = registryFixture();
    const outputFrame = new Uint8Array(1_200_001);
    outputFrame[0] = 1;
    outputFrame.fill(65, 1);
    const connection = socket([
      sessionInfo(),
      { type: "message", data: outputFrame },
      binary([3, 0]),
    ]);
    const connector = {
      connect: vi.fn(async () => connection),
      kill: vi.fn(async () => undefined),
    };
    const adapter = createSpritesExecProcessAdapter({
      connector,
      withTransaction: db.withTransaction,
      workerId: "worker-a",
      heartbeatIntervalMs: 250,
      leaseDurationMs: 2_000,
    });

    const process = await adapter.spawn({
      identity,
      command: "printf large-output",
      workingDirectory: "/workspace",
    });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(db.queries.some((sql) => sql.includes("SET attach_lease_expires_at"))).toBe(true);

    const stdout = await readBytes(process.stdout);
    await expect(process.wait()).resolves.toEqual({ exitCode: 0 });
    expect(stdout.byteLength).toBe(1_200_000);
    expect(db.state.outputOffset).toBe("1200000");
  });

  it("rejects environment payloads beyond Sprites provider limits before connecting", async () => {
    const db = registryFixture();
    const connector = {
      connect: vi.fn(async () => socket([sessionInfo()])),
      kill: vi.fn(async () => undefined),
    };
    const adapter = createSpritesExecProcessAdapter({
      connector,
      withTransaction: db.withTransaction,
      workerId: "worker-a",
    });
    const tooManyVariables = Object.fromEntries(
      Array.from({ length: 65 }, (_, index) => [`VAR_${index}`, "value"]),
    );

    await expect(adapter.spawn({
      identity,
      command: "true",
      workingDirectory: "/workspace",
      env: tooManyVariables,
    })).rejects.toMatchObject({ code: "provider_failed" });
    await expect(adapter.spawn({
      identity,
      command: "true",
      workingDirectory: "/".padEnd(4098, "x"),
    })).rejects.toMatchObject({ code: "provider_failed" });
    expect(connector.connect).not.toHaveBeenCalled();
  });


  it("marks an uncertain pre-session spawn as lost instead of a clean failure", async () => {
    const db = registryFixture();
    const connector = {
      connect: vi.fn(async () => {
        throw new Error("socket dropped before session_info");
      }),
      kill: vi.fn(async () => undefined),
    };
    const adapter = createSpritesExecProcessAdapter({
      connector,
      withTransaction: db.withTransaction,
      workerId: "worker-a",
    });

    await expect(adapter.spawn({
      identity,
      command: "make test",
      workingDirectory: "/workspace",
    })).rejects.toThrow("socket dropped before session_info");
    expect(connector.connect).toHaveBeenCalledTimes(1);
    expect(db.state.state).toBe("lost");
    expect(db.state.errorCode).toBe("spawn_outcome_unknown");
  });


  it("waits for an old worker lease to expire before resuming at the stored offset", async () => {
    const db = registryFixture();
    db.state.execSessionId = "remote-exec-1";
    db.state.state = "running";
    db.state.outputOffset = "2";
    db.state.version = "3";
    db.state.attachOwner = "worker-old";
    db.state.attachLeaseExpiresAt = new Date(Date.now() + 350).toISOString();
    db.chunks.push({
      sequence: "0",
      startOffset: "0",
      endOffset: "2",
      channel: "stdout",
      bytes: Uint8Array.of(65, 66),
    });
    const connection = socket([
      sessionInfo(),
      binary([2, 67]),
      binary([3, 0]),
    ]);
    const connector = {
      connect: vi.fn(async () => connection),
      kill: vi.fn(async () => undefined),
    };
    const adapter = createSpritesExecProcessAdapter({
      connector,
      withTransaction: db.withTransaction,
      workerId: "worker-new",
    });

    const process = await adapter.resume({
      scope: {
        tenantId: identity.tenantId,
        eveSessionId: identity.eveSessionId,
        providerProcessId: identity.providerProcessId,
      },
    });
    const exit = await process.wait();
    const [stdout, stderr] = await Promise.all([
      readBytes(process.stdout),
      readBytes(process.stderr),
    ]);

    expect(exit).toEqual({ exitCode: 0 });
    expect(stdout).toEqual(Uint8Array.of(65, 66));
    expect(stderr).toEqual(Uint8Array.of(67));
    expect(connector.connect).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: "remote-exec-1",
      outputOffset: 2,
    }));
    expect(db.state.state).toBe("exited");
    expect(db.state.outputOffset).toBe("3");
    expect(connection.send).toHaveBeenCalledWith(Uint8Array.of(4));
  });


  it("replays committed binary output after a worker restart before streaming new bytes", async () => {
    const db = registryFixture();
    db.state.execSessionId = "remote-exec-1";
    db.state.state = "running";
    db.state.outputOffset = "4";
    db.state.version = "3";
    db.state.attachOwner = "worker-old";
    db.state.attachLeaseExpiresAt = new Date(Date.now() - 1000).toISOString();
    db.chunks.push(
      { sequence: "0", startOffset: "0", endOffset: "2", channel: "stdout", bytes: Uint8Array.of(0, 255) },
      { sequence: "2", startOffset: "2", endOffset: "4", channel: "stderr", bytes: Uint8Array.of(195, 40) },
    );
    const connection = socket([
      sessionInfo(),
      binary([1, 65]),
      binary([3, 0]),
    ]);
    const connector = {
      connect: vi.fn(async () => connection),
      kill: vi.fn(async () => undefined),
    };
    const adapter = createSpritesExecProcessAdapter({
      connector,
      withTransaction: db.withTransaction,
      workerId: "worker-new",
    });
    const process = await adapter.resume({
      scope: {
        tenantId: identity.tenantId,
        eveSessionId: identity.eveSessionId,
        providerProcessId: identity.providerProcessId,
      },
    });
    const [stdout, stderr, exit] = await Promise.all([
      readBytes(process.stdout),
      readBytes(process.stderr),
      process.wait(),
    ]);
    expect(stdout).toEqual(Uint8Array.of(0, 255, 65));
    expect(stderr).toEqual(Uint8Array.of(195, 40));
    expect(exit).toEqual({ exitCode: 0 });
    expect(connector.connect).toHaveBeenCalledWith(expect.objectContaining({ outputOffset: 4 }));
    expect(db.chunks.map((chunk) => [chunk.startOffset, chunk.endOffset]))
      .toEqual([["0", "2"], ["2", "4"], ["4", "5"]]);
  });


  it("replays a completed process result without reconnecting or respawning", async () => {
    const db = registryFixture();
    db.state.state = "exited";
    db.state.execSessionId = "remote-exec-complete";
    db.state.exitCode = 7;
    db.state.outputOffset = "5";
    db.chunks.push(
      { sequence: "0", startOffset: "0", endOffset: "2", channel: "stdout", bytes: Uint8Array.of(0, 255) },
      { sequence: "2", startOffset: "2", endOffset: "5", channel: "stderr", bytes: Uint8Array.of(65, 66, 67) },
    );
    const connector = {
      connect: vi.fn(async () => socket([])),
      kill: vi.fn(async () => undefined),
    };
    const adapter = createSpritesExecProcessAdapter({
      connector,
      withTransaction: db.withTransaction,
      workerId: "worker-retry",
    });

    const process = await adapter.resume({
      scope: {
        tenantId: identity.tenantId,
        eveSessionId: identity.eveSessionId,
        providerProcessId: identity.providerProcessId,
      },
    });
    const [stdout, stderr, result] = await Promise.all([
      readBytes(process.stdout),
      readBytes(process.stderr),
      process.wait(),
    ]);

    expect(stdout).toEqual(Uint8Array.of(0, 255));
    expect(stderr).toEqual(Uint8Array.of(65, 66, 67));
    expect(result).toEqual({ exitCode: 7 });
    expect(connector.connect).not.toHaveBeenCalled();
    expect(db.queries.some((query) => query.includes("SET attach_owner"))).toBe(false);
  });


  it("rolls back output offsets and terminates the remote process when tenant quota is exceeded", async () => {
    const db = registryFixture();
    const connector = {
      connect: vi.fn(async () => socket([sessionInfo(), binary([1, 65])])),
      kill: vi.fn(async () => undefined),
    };
    const withTransaction: SpritesExecTransactionRunner = async (work) =>
      db.withTransaction((client) => work({
        query: async (sql: string, values?: unknown[]) => {
          if (sql.includes("INSERT INTO app.sprites_exec_output_chunks")) {
            throw new SpritesExecRegistryError("tenant_quota_exceeded", "tenant quota reached");
          }
          return client.query(sql, values);
        },
        release: vi.fn(),
      } as unknown as DatabaseTransactionClient));
    const adapter = createSpritesExecProcessAdapter({
      connector,
      withTransaction,
      workerId: "worker-tenant-quota",
    });
    const process = await adapter.spawn({
      identity,
      command: "printf x",
      workingDirectory: "/workspace",
    });

    await expect(process.wait()).rejects.toMatchObject({ code: "tenant_quota_exceeded" });
    expect(db.state.state).toBe("failed");
    expect(db.state.errorCode).toBe("tenant_quota_exceeded");
    expect(db.state.outputOffset).toBe("0");
    expect(db.chunks).toHaveLength(0);
    expect(connector.kill).toHaveBeenCalledTimes(1);
  });

  it("retries a durable termination intent after the provider kill request fails", async () => {
    const db = registryFixture();
    const connector = {
      connect: vi.fn(async () => socket([sessionInfo(), binary([1, 65])])),
      kill: vi.fn()
        .mockRejectedValueOnce(new Error("temporary provider failure"))
        .mockResolvedValue(undefined),
    };
    const withTransaction: SpritesExecTransactionRunner = async (work) =>
      db.withTransaction((client) => work({
        query: async (sql: string, values?: unknown[]) => {
          if (sql.includes("INSERT INTO app.sprites_exec_output_chunks")) {
            throw new SpritesExecRegistryError("tenant_quota_exceeded", "tenant quota reached");
          }
          return client.query(sql, values);
        },
        release: vi.fn(),
      } as unknown as DatabaseTransactionClient));
    const adapter = createSpritesExecProcessAdapter({
      connector,
      withTransaction,
      workerId: "worker-termination-retry",
    });
    const process = await adapter.spawn({
      identity,
      command: "printf x",
      workingDirectory: "/workspace",
    });

    await expect(process.wait()).rejects.toMatchObject({ code: "tenant_quota_exceeded" });
    expect(db.state.state).toBe("failed");
    expect(db.termination).toMatchObject({ status: "pending", attempts: 1 });
    expect(connector.kill).toHaveBeenCalledTimes(1);

    const result = await adapter.reconcileTerminations({ limit: 1 });
    expect(result).toEqual({ attempted: 1, resolved: 1, deferred: 0 });
    expect(db.termination).toMatchObject({ status: "resolved", attempts: 2 });
    expect(connector.kill).toHaveBeenCalledTimes(2);
  });

  it("fails the process with a durable quota error when output exceeds the per-process limit", async () => {
    const db = registryFixture();
    const connector = {
      connect: vi.fn(async () => socket([sessionInfo(), binary([1, 65])])),
      kill: vi.fn(async () => undefined),
    };
    const withTransaction: SpritesExecTransactionRunner = async (work) =>
      db.withTransaction(async (client) => work({
        query: async (sql: string, values?: unknown[]) => {
          if (sql.includes("SET output_offset")) {
            throw new SpritesExecRegistryError("output_limit_exceeded", "output quota reached");
          }
          return client.query(sql, values);
        },
        release: vi.fn(),
      } as unknown as DatabaseTransactionClient));
    const adapter = createSpritesExecProcessAdapter({
      connector,
      withTransaction,
      workerId: "worker-quota",
    });
    const process = await adapter.spawn({
      identity,
      command: "printf x",
      workingDirectory: "/workspace",
    });

    await expect(process.wait()).rejects.toMatchObject({ code: "output_limit_exceeded" });
    expect(db.state.state).toBe("failed");
    expect(db.state.errorCode).toBe("output_limit_exceeded");
    expect(connector.kill).toHaveBeenCalledTimes(1);
  });

});