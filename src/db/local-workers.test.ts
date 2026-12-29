import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  consumeLocalWorkerRequestNonce,
  findLocalWorkerForAuthentication,
} from "./local-workers.js";
import type { DatabaseTransactionClient } from "./transaction.js";

const workerId = "33000000-0000-4000-8000-000000000003";
const tenantId = "11000000-0000-4000-8000-000000000001";
const workspaceId = "22000000-0000-4000-8000-000000000002";
const requestId = "44000000-0000-4000-8000-000000000004";
const now = 1_800_000_000_000;

function clientWith(responses: Array<{ rows?: unknown[]; rowCount?: number | null }>) {
  const queue = [...responses];
  const query = vi.fn(async (_sql: string, _values?: unknown[]) => {
    const next = queue.shift();
    if (!next) throw new Error("Unexpected query.");
    return { rows: next.rows ?? [], rowCount: next.rowCount ?? 0 };
  });
  return { client: { query, release: vi.fn() } as unknown as DatabaseTransactionClient, query };
}

describe("paired local worker registry access", () => {
  it("looks up only the exact worker and key pair, then validates Ed25519 public key type", async () => {
    const pair = generateKeyPairSync("ed25519");
    const { client, query } = clientWith([{
      rows: [{
        workerId, tenantId, workspaceId,
        pairedBySubject: "owner-123",
        publicKeyPem: pair.publicKey.export({ type: "spki", format: "pem" }),
        status: "active",
      }],
    }]);
    await expect(findLocalWorkerForAuthentication(client, workerId, "key-01"))
      .resolves.toMatchObject({ workerId, tenantId, workspaceId, status: "active" });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("app.lookup_local_worker_for_auth($1::uuid, $2)"),
      [workerId, "key-01"],
    );
  });

  it("returns null for an unknown worker without guessing a tenant", async () => {
    const { client } = clientWith([{ rows: [] }]);
    await expect(findLocalWorkerForAuthentication(client, workerId, "key-01")).resolves.toBeNull();
  });

  it("rejects malformed identifiers before database access", async () => {
    const { client, query } = clientWith([]);
    await expect(findLocalWorkerForAuthentication(client, "not-a-uuid", "key-01"))
      .rejects.toThrow("Worker identity is invalid");
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects non-Ed25519 public keys returned by the registry", async () => {
    const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const { client } = clientWith([{
      rows: [{
        workerId, tenantId, workspaceId,
        pairedBySubject: "owner-123",
        publicKeyPem: pair.publicKey.export({ type: "spki", format: "pem" }),
        status: "active",
      }],
    }]);
    await expect(findLocalWorkerForAuthentication(client, workerId, "key-01"))
      .rejects.toThrow("not Ed25519");
  });

  it("consumes a nonce once and updates worker heartbeat in the same transaction", async () => {
    const { client, query } = clientWith([
      { rows: [{ workerId }], rowCount: 1 },
      { rows: [], rowCount: 1 },
    ]);
    await expect(consumeLocalWorkerRequestNonce(client, {
      workerId, tenantId, workspaceId, requestId, keyId: "key-01",
      nonce: "A".repeat(22),
      expiresAt: new Date(now + 120_000).toISOString(),
    }, now)).resolves.toBe(true);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0]?.[0]).toContain("ON CONFLICT DO NOTHING");
    expect(query.mock.calls[0]?.[0]).toContain("worker.status IN");
    expect(query.mock.calls[1]?.[0]).toContain("SET last_seen_at = now()");
    expect(query.mock.calls[1]?.[0]).toContain("status IN");
  });

  it("rejects a replay without updating the worker heartbeat", async () => {
    const { client, query } = clientWith([{ rows: [], rowCount: 0 }]);
    await expect(consumeLocalWorkerRequestNonce(client, {
      workerId, tenantId, workspaceId, requestId, keyId: "key-01",
      nonce: "A".repeat(22),
      expiresAt: new Date(now + 120_000).toISOString(),
    }, now)).resolves.toBe(false);
    expect(query).toHaveBeenCalledOnce();
  });

  it("rejects expired or excessively long nonce windows before database access", async () => {
    const { client, query } = clientWith([]);
    await expect(consumeLocalWorkerRequestNonce(client, {
      workerId, tenantId, workspaceId, requestId, keyId: "key-01",
      nonce: "A".repeat(22),
      expiresAt: new Date(now).toISOString(),
    }, now)).rejects.toThrow("expiry");
    await expect(consumeLocalWorkerRequestNonce(client, {
      workerId, tenantId, workspaceId, requestId, keyId: "key-01",
      nonce: "A".repeat(22),
      expiresAt: new Date(now + 11 * 60_000).toISOString(),
    }, now)).rejects.toThrow("expiry");
    expect(query).not.toHaveBeenCalled();
  });

  it("fails closed if the worker is revoked between nonce insertion and heartbeat update", async () => {
    const { client } = clientWith([
      { rows: [{ workerId }], rowCount: 1 },
      { rows: [], rowCount: 0 },
    ]);
    await expect(consumeLocalWorkerRequestNonce(client, {
      workerId, tenantId, workspaceId, requestId, keyId: "key-01",
      nonce: "A".repeat(22),
      expiresAt: new Date(now + 120_000).toISOString(),
    }, now)).rejects.toThrow("revoked");
  });
});
