import { describe, expect, it, vi } from "vitest";
import {
  advanceSpritesExecOutputOffset,
  appendSpritesExecOutputChunk,
  claimSpritesExecAttachment,
  claimSpritesExecTermination,
  enqueueSpritesExecTermination,
  createStartingSpritesExec,
  finishActiveSpritesExecsForSession,
  finishSpritesExec,
  finishStartingSpritesExec,
  listSpritesExecOutputChunks,
  resolveSpritesExecTermination,
  retrySpritesExecTermination,
  MAX_SPRITES_EXEC_OUTPUT_BYTES,
  MAX_SPRITES_EXEC_OUTPUT_BYTES_PER_TENANT,
  recordSpritesExecSession,
  renewSpritesExecAttachment,
  releaseSpritesExecAttachment,
} from "./sprites-exec-registry.js";
import type { DatabaseTransactionClient } from "./transaction.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const eveSessionId = "eve-session-abc";
const providerProcessId = "20000000-0000-4000-8000-000000000002";
const id = "30000000-0000-4000-8000-000000000003";
const spriteId = "sprite-abc";
const spriteName = `ed-${"a".repeat(40)}`;
const externalGroupId = "workspace-group";
const scope = { tenantId, eveSessionId, providerProcessId };
const identity = {
  ...scope, id, spriteId, spriteName, externalGroupId,
};

function row(overrides: Record<string, unknown> = {}) {
  return {
    id,
    tenantId,
    eveSessionId,
    providerProcessId,
    spriteId,
    spriteName,
    externalGroupId,
    eveCallId: null,
    payloadHash: null,
    execSessionId: "remote-exec-1",
    state: "running",
    outputOffset: "0",
    version: "2",
    attachOwner: "worker-a",
    attachLeaseExpiresAt: "2026-12-23T12:00:00.000Z",
    exitCode: null,
    errorCode: null,
    ...overrides,
  };
}

function createClient(responses: Array<{ rows?: unknown[]; rowCount?: number | null }>) {
  const queue = [...responses];
  const query = vi.fn(async (sql: string, values?: unknown[]) => {
    const next = queue.shift();
    if (!next) throw new Error(`Unexpected query: ${sql}`);
    return { rows: next.rows ?? [], rowCount: next.rowCount ?? 0 };
  });
  return {
    query,
    asClient: { query, release: vi.fn() } as unknown as DatabaseTransactionClient,
  };
}

describe("Sprites exec durable registry", () => {
  it("creates a starting record before provider spawn", async () => {
    const client = createClient([{ rows: [row({
      state: "starting",
      execSessionId: null,
      attachOwner: null,
      attachLeaseExpiresAt: null,
      version: "0",
    })], rowCount: 1 }]);
    const result = await createStartingSpritesExec(client.asClient, identity);
    expect(result.created).toBe(true);
    expect(result.record.state).toBe("starting");
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining("ON CONFLICT (tenant_id, eve_session_id, provider_process_id) DO NOTHING"),
      [id, tenantId, eveSessionId, providerProcessId, spriteId, spriteName, externalGroupId, null, null],
    );
  });

  it("uses the full immutable identity when an idempotency key already exists", async () => {
    const client = createClient([
      { rows: [], rowCount: 0 },
      { rows: [row()], rowCount: 1 },
    ]);
    const result = await createStartingSpritesExec(client.asClient, identity);
    expect(result.created).toBe(false);
    expect(result.record.id).toBe(id);
    expect(client.query.mock.calls[1]?.[0]).toContain("WHERE tenant_id = $1::uuid");
    expect(client.query.mock.calls[1]?.[0]).toContain("AND eve_session_id = $2");
    expect(client.query.mock.calls[1]?.[0]).toContain("AND provider_process_id = $3::uuid");
  });

  it("reuses the original database row when a stable process id is retried", async () => {
    const retryIdentity = { ...identity, id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
    const client = createClient([
      { rows: [], rowCount: 0 },
      { rows: [row({ id })], rowCount: 1 },
    ]);
    const result = await createStartingSpritesExec(client.asClient, retryIdentity);
    expect(result.created).toBe(false);
    expect(result.record.id).toBe(id);
  });

  it("fences all active process leases when the owning Sprite ends", async () => {
    const client = createClient([{ rows: [{ finishedCount: "2" }], rowCount: 1 }]);
    const count = await finishActiveSpritesExecsForSession(client.asClient, {
      tenantId,
      eveSessionId,
      spriteId,
      spriteName,
      externalGroupId,
      outcome: "lost",
      errorCode: "sandbox_session_ended",
    });
    expect(count).toBe(2);
    expect(client.query.mock.calls[0]?.[0]).toContain("lifecycle_state IN ('starting', 'running')");
    expect(client.query.mock.calls[0]?.[0]).toContain("attach_owner = NULL");
    expect(client.query.mock.calls[0]?.[0]).toContain("AND sprite_name = $4");
    expect(client.query.mock.calls[0]?.[0]).toContain("INSERT INTO app.sprites_exec_termination_outbox");
    expect(client.query.mock.calls[0]?.[0]).toContain("FROM fenced");
    expect(client.query.mock.calls[0]?.[0]).toContain("WHERE exec_session_id IS NOT NULL");
    expect(client.query.mock.calls[0]?.[0]).toContain("ON CONFLICT (tenant_id, process_id) DO NOTHING");
  });

  it("rejects invalid tenant and Sprite identity before database access", async () => {
    const client = createClient([]);
    await expect(createStartingSpritesExec(client.asClient, {
      ...identity,
      spriteName: "ed-untrusted-prefix",
    })).rejects.toMatchObject({ code: "invalid_input" });
    expect(client.query).not.toHaveBeenCalled();
  });

  it("persists remote session_info with a compare-and-swap transition", async () => {
    const client = createClient([{ rows: [row({ version: "3" })], rowCount: 1 }]);
    const result = await recordSpritesExecSession(client.asClient, {
      ...scope,
      execSessionId: "remote-exec-1",
      expectedVersion: 2,
    });
    expect(result.status).toBe("updated");
    expect(client.query.mock.calls[0]?.[0]).toContain("lifecycle_state = 'starting'");
    expect(client.query.mock.calls[0]?.[0]).toContain("exec_session_id IS NULL");
    expect(client.query.mock.calls[0]?.[0]).toContain("version = $5::bigint");
  });

  it("allows only one worker to claim a running process lease", async () => {
    const winner = createClient([{ rows: [row({ version: "3" })], rowCount: 1 }]);
    const result = await claimSpritesExecAttachment(winner.asClient, {
      ...scope, owner: "worker-b", expectedVersion: 2,
    });
    expect(result.status).toBe("updated");
    expect(winner.query.mock.calls[0]?.[0]).toContain("attach_lease_expires_at IS NULL OR attach_lease_expires_at <= now()");

    const loser = createClient([{ rows: [], rowCount: 0 }]);
    await expect(claimSpritesExecAttachment(loser.asClient, {
      ...scope, owner: "worker-c", expectedVersion: 2,
    })).resolves.toEqual({ status: "conflict" });
  });


  it("treats a duplicate identical session_info as idempotent", async () => {
    const client = createClient([
      { rows: [], rowCount: 0 },
      { rows: [row({ version: "3" })], rowCount: 1 },
    ]);
    const result = await recordSpritesExecSession(client.asClient, {
      ...scope, execSessionId: "remote-exec-1", expectedVersion: 1,
    });
    expect(result.status).toBe("updated");
    expect(client.query).toHaveBeenCalledTimes(2);
  });

  it("renews only the current worker's unexpired attachment lease", async () => {
    const client = createClient([{ rows: [row({ version: "4" })], rowCount: 1 }]);
    const result = await renewSpritesExecAttachment(client.asClient, {
      ...scope, owner: "worker-a", expectedVersion: 3, leaseDurationMs: 12_000,
    });
    expect(result.status).toBe("updated");
    expect(client.query.mock.calls[0]?.[0]).toContain("attach_owner = $4");
    expect(client.query.mock.calls[0]?.[0]).toContain("attach_lease_expires_at > now()");
    expect(client.query.mock.calls[0]?.[0]).toContain("version = $6::bigint");
  });

  it("rejects unsafe lease durations before querying", async () => {
    const client = createClient([]);
    await expect(renewSpritesExecAttachment(client.asClient, {
      ...scope, owner: "worker-a", expectedVersion: 3, leaseDurationMs: 60_000,
    })).rejects.toMatchObject({ code: "invalid_input" });
    expect(client.query).not.toHaveBeenCalled();
  });

  it("fences lease release to the current owner and version", async () => {
    const client = createClient([{ rows: [], rowCount: 0 }]);
    await expect(releaseSpritesExecAttachment(client.asClient, {
      ...scope, owner: "stale-worker", expectedVersion: 1,
    })).resolves.toEqual({ status: "conflict" });
    expect(client.query.mock.calls[0]?.[0]).toContain("attach_owner = $4");
    expect(client.query.mock.calls[0]?.[0]).toContain("version = $5::bigint");
    expect(client.query.mock.calls[0]?.[0]).toContain("attach_lease_expires_at > now()");
  });

  it("advances output only from the exact previous offset under a live lease", async () => {
    const client = createClient([{ rows: [row({ outputOffset: "128", version: "3" })], rowCount: 1 }]);
    const result = await advanceSpritesExecOutputOffset(client.asClient, {
      ...scope,
      owner: "worker-a",
      expectedVersion: 2,
      expectedOffset: 0,
      nextOffset: 128,
    });
    expect(result.status).toBe("updated");
    expect(client.query.mock.calls[0]?.[0]).toContain("output_offset = $7::bigint");
    expect(client.query.mock.calls[0]?.[0]).toContain("$6::bigint > output_offset");
    expect(client.query.mock.calls[0]?.[0]).toContain("attach_lease_expires_at > now()");
  });

  it("rejects offset rewind, no-op offsets, and unsafe counters", async () => {
    const client = createClient([]);
    await expect(advanceSpritesExecOutputOffset(client.asClient, {
      ...scope, owner: "worker-a", expectedVersion: 2, expectedOffset: 20, nextOffset: 19,
    })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(advanceSpritesExecOutputOffset(client.asClient, {
      ...scope, owner: "worker-a", expectedVersion: 2, expectedOffset: 20, nextOffset: 20,
    })).rejects.toMatchObject({ code: "invalid_input" });
    expect(client.query).not.toHaveBeenCalled();
  });

  it("requires the current owner and version to set a terminal state", async () => {
    const client = createClient([{ rows: [row({
      state: "exited",
      exitCode: 0,
      attachOwner: null,
      attachLeaseExpiresAt: null,
      version: "3",
    })], rowCount: 1 }]);
    const result = await finishSpritesExec(client.asClient, {
      ...scope, owner: "worker-a", expectedVersion: 2, outcome: "exited", exitCode: 0,
    });
    expect(result.status).toBe("updated");
    expect(client.query.mock.calls[0]?.[0]).toContain("lifecycle_state = 'running'");
    expect(client.query.mock.calls[0]?.[0]).toContain("attach_owner = $4");
    expect(client.query.mock.calls[0]?.[0]).toContain("version = $5::bigint");
    expect(client.query.mock.calls[0]?.[0]).toContain("completed_at = now()");
  });


  it("marks a spawn failure before session_info without inventing an exec session", async () => {
    const client = createClient([{ rows: [row({
      state: "failed",
      execSessionId: null,
      attachOwner: null,
      attachLeaseExpiresAt: null,
      errorCode: "provider_spawn_failed",
      version: "1",
    })], rowCount: 1 }]);
    const result = await finishStartingSpritesExec(client.asClient, {
      ...scope, expectedVersion: 0, outcome: "failed", errorCode: "provider_spawn_failed",
    });
    expect(result.status).toBe("updated");
    expect(client.query.mock.calls[0]?.[0]).toContain("lifecycle_state = 'starting'");
    expect(client.query.mock.calls[0]?.[0]).not.toContain("exec_session_id =");
  });

  it("treats a duplicate identical terminal event as idempotent", async () => {
    const terminal = row({
      state: "exited",
      exitCode: 0,
      attachOwner: null,
      attachLeaseExpiresAt: null,
      version: "3",
    });
    const client = createClient([
      { rows: [], rowCount: 0 },
      { rows: [terminal], rowCount: 1 },
    ]);
    const result = await finishSpritesExec(client.asClient, {
      ...scope, owner: "worker-a", expectedVersion: 2, outcome: "exited", exitCode: 0,
    });
    expect(result.status).toBe("updated");
    expect(client.query).toHaveBeenCalledTimes(2);
    expect(client.query.mock.calls[1]?.[0]).toContain("AND provider_process_id = $3::uuid");
  });

  it("rejects exit codes on non-exit terminal outcomes", async () => {
    const client = createClient([]);
    await expect(finishSpritesExec(client.asClient, {
      ...scope, owner: "worker-a", expectedVersion: 2, outcome: "cancelled", exitCode: 0,
    })).rejects.toMatchObject({ code: "invalid_input" });
    expect(client.query).not.toHaveBeenCalled();
  });

  it("persists and compares Eve call identity and payload hash on idempotent creation", async () => {
    const invocationIdentity = {
      ...identity,
      eveCallId: "call_stable_123",
      payloadHash: "a".repeat(64),
    };
    const client = createClient([
      { rows: [row({
        state: "starting",
        execSessionId: null,
        attachOwner: null,
        attachLeaseExpiresAt: null,
        version: "0",
        eveCallId: "call_stable_123",
        payloadHash: "a".repeat(64),
      })], rowCount: 1 },
    ]);
    const result = await createStartingSpritesExec(client.asClient, invocationIdentity);
    expect(result.created).toBe(true);
    expect(result.record.eveCallId).toBe("call_stable_123");
    expect(result.record.payloadHash).toBe("a".repeat(64));
    expect(client.query.mock.calls[0]?.[0]).toContain("eve_call_id, payload_hash");
    expect(client.query.mock.calls[0]?.[1]?.slice(-2)).toEqual(["call_stable_123", "a".repeat(64)]);
  });

  it("rejects a retry that reuses an Eve call ID with a different payload hash", async () => {
    const invocationIdentity = {
      ...identity,
      eveCallId: "call_stable_123",
      payloadHash: "b".repeat(64),
    };
    const client = createClient([
      { rows: [], rowCount: 0 },
      { rows: [row({ eveCallId: "call_stable_123", payloadHash: "a".repeat(64) })], rowCount: 1 },
    ]);
    await expect(createStartingSpritesExec(client.asClient, invocationIdentity))
      .rejects.toMatchObject({ code: "identity_conflict" });
  });

  it("rejects incomplete or malformed invocation identity before database access", async () => {
    const client = createClient([]);
    await expect(createStartingSpritesExec(client.asClient, {
      ...identity, eveCallId: "call_stable_123",
    })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(createStartingSpritesExec(client.asClient, {
      ...identity, eveCallId: "call_stable_123", payloadHash: "not-a-sha256",
    })).rejects.toMatchObject({ code: "invalid_input" });
    expect(client.query).not.toHaveBeenCalled();
  });


  it("rejects output beyond the per-process byte quota before database access", async () => {
    const client = createClient([]);
    await expect(appendSpritesExecOutputChunk(client.asClient, {
      ...scope,
      owner: "worker-a",
      expectedVersion: 2,
      expectedOffset: MAX_SPRITES_EXEC_OUTPUT_BYTES,
      channel: "stdout",
      bytes: Uint8Array.of(1),
    })).rejects.toMatchObject({ code: "output_limit_exceeded" });
    expect(client.query).not.toHaveBeenCalled();
  });

  it("maps the tenant-wide quota constraint to a typed registry error", async () => {
    const client = createClient([]);
    const updated = row({ outputOffset: "1", version: "3" });
    const quotaError = Object.assign(new Error("tenant quota"), {
      code: "23514",
      constraint: "sprites_exec_output_tenant_quota",
    });
    client.query
      .mockResolvedValueOnce({ rows: [updated], rowCount: 1 })
      .mockRejectedValueOnce(quotaError);

    await expect(appendSpritesExecOutputChunk(client.asClient, {
      ...scope,
      owner: "worker-a",
      expectedVersion: 2,
      expectedOffset: 0,
      channel: "stdout",
      bytes: Uint8Array.of(1),
    })).rejects.toMatchObject({ code: "tenant_quota_exceeded" });
    expect(client.query).toHaveBeenCalledTimes(2);
    expect(MAX_SPRITES_EXEC_OUTPUT_BYTES_PER_TENANT).toBe(256 * 1024 * 1024);
  });

  it("excludes expired output chunks from replay", async () => {
    const client = createClient([{ rows: [], rowCount: 0 }]);
    await expect(listSpritesExecOutputChunks(client.asClient, scope)).resolves.toEqual([]);
    expect(client.query.mock.calls[0]?.[0]).toContain("expires_at > now()");
  });

  it("claims termination work with a fencing token and rejects stale settlement", async () => {
    const leaseToken = "50000000-0000-4000-8000-000000000005";
    const query = vi.fn()
      .mockResolvedValueOnce({
        rows: [{
          id: "40000000-0000-4000-8000-000000000004",
          tenantId,
          processId: id,
          spriteName,
          execSessionId: "remote-exec-1",
          attempts: 2,
          leaseOwner: "worker-a",
          leaseToken,
        }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const client = { query, release: vi.fn() } as unknown as DatabaseTransactionClient;

    const lease = await claimSpritesExecTermination(client, {
      owner: "worker-a",
      leaseDurationMs: 20_000,
      scope,
    });
    expect(lease).toMatchObject({
      tenantId,
      processId: id,
      spriteName,
      execSessionId: "remote-exec-1",
      attempts: 2,
      leaseOwner: "worker-a",
      leaseToken,
    });
    expect(query.mock.calls[0]?.[0]).toContain("FOR UPDATE SKIP LOCKED");

    const resolved = await resolveSpritesExecTermination(client, {
      id: lease!.id,
      leaseOwner: "worker-a",
      leaseToken: "60000000-0000-4000-8000-000000000006",
    });
    expect(resolved).toBe(false);
    expect(query.mock.calls[1]?.[0]).toContain("lease_token = $3::uuid");
  });

  it("schedules bounded termination retries using the current lease token", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 1 });
    const client = { query, release: vi.fn() } as unknown as DatabaseTransactionClient;
    const updated = await retrySpritesExecTermination(client, {
      id: "40000000-0000-4000-8000-000000000004",
      leaseOwner: "worker-a",
      leaseToken: "50000000-0000-4000-8000-000000000005",
      delayMs: 8_000,
      error: "temporary provider failure",
    });
    expect(updated).toBe(true);
    expect(query.mock.calls[0]?.[0]).toContain("next_attempt_at = now()");
    expect(query.mock.calls[0]?.[0]).toContain("lease_expires_at > now()");
  });

  it("inserts termination intents idempotently from the scoped process record", async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: "40000000-0000-4000-8000-000000000004" }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const client = { query, release: vi.fn() } as unknown as DatabaseTransactionClient;

    await expect(enqueueSpritesExecTermination(client, scope)).resolves.toBe(true);
    await expect(enqueueSpritesExecTermination(client, scope)).resolves.toBe(false);
    expect(query.mock.calls[0]?.[0]).toContain("INSERT INTO app.sprites_exec_termination_outbox");
    expect(query.mock.calls[0]?.[0]).toContain("FROM app.sprites_exec_processes");
    expect(query.mock.calls[0]?.[0]).toContain("ON CONFLICT (tenant_id, process_id) DO NOTHING");
    expect(query.mock.calls[0]?.[1]).toEqual([tenantId, scope.eveSessionId, scope.providerProcessId]);
  });

});