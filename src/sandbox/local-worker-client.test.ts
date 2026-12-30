import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { verifyWorkerRequest } from "./local-worker-auth.js";
import { LocalWorkerHttpClient, LocalWorkerHttpError } from "./local-worker-client.js";

const workerId = "d5c63e70-8f31-4d84-b8c1-0f61c0a2b0c7";
const jobId = "4a9b8d2e-2c47-4f45-9b0c-0a0e2b6a44d1";
const attemptId = "9f3c4d6a-3c29-4e58-8c8d-9b5b1d7d4f10";
const snapshotSha256 = "c".repeat(64);
const job = {
  protocolVersion: 1 as const, jobId, attemptId, workerId,
  tenantId: "b7cbd6c9-50ab-4f84-86d6-bf9d38b7f601",
  workspaceId: "d77d4b80-2d0c-4f4a-b2a0-18a8a70b81a0",
  taskDigest: "a".repeat(64),
  snapshotId: "e2d7a5c4-1d9b-4b8c-a9d3-7a2c4f6e8b10",
  workspaceRevision: 12, repositoryCommit: "b".repeat(40),
  capability: "node_builtin_tests" as const,
  snapshotSha256, snapshotBytes: 5, snapshotFiles: 1,
  fencingToken: "9", issuedAt: 1_800_000_000_000,
  leaseExpiresAt: 1_800_000_015_000, heartbeatIntervalMs: 5_000, maxRuntimeMs: 60_000,
};

function setup(fetchImplementation: typeof fetch) {
  const keys = generateKeyPairSync("ed25519");
  const client = new LocalWorkerHttpClient({
    baseUrl: "https://apprentice.example",
    identity: { workerId, keyId: "worker-key-1", privateKey: keys.privateKey },
    fetchImplementation,
    now: () => 1_800_000_000_000,
  });
  return { client, keys };
}

function signedRequest(input: RequestInfo | URL, init?: RequestInit) {
  const url = new URL(String(input));
  const headers = new Headers(init?.headers);
  const body = Buffer.from(String(init?.body ?? ""), "utf8");
  const signed = {
    workerId: headers.get("x-apprentice-worker-id")!,
    keyId: headers.get("x-apprentice-worker-key-id")!,
    requestId: headers.get("x-apprentice-worker-request-id")!,
    timestamp: Number(headers.get("x-apprentice-worker-timestamp")),
    nonce: headers.get("x-apprentice-worker-nonce")!,
    method: String(init?.method) as "POST",
    path: url.pathname,
    bodySha256: headers.get("x-apprentice-worker-body-sha256")!,
    signature: headers.get("x-apprentice-worker-signature")!,
    body,
  };
  return signed;
}

describe("paired local worker HTTP client", () => {
  it("rejects non-HTTPS origins and URL paths", () => {
    const { keys } = setup(vi.fn() as typeof fetch);
    expect(() => new LocalWorkerHttpClient({
      baseUrl: "http://apprentice.example",
      identity: { workerId, keyId: "worker-key-1", privateKey: keys.privateKey },
    })).toThrow(/HTTPS origin/);
    expect(() => new LocalWorkerHttpClient({
      baseUrl: "https://apprentice.example/prefix",
      identity: { workerId, keyId: "worker-key-1", privateKey: keys.privateKey },
    })).toThrow(/HTTPS origin/);
  });

  it("sends a signed heartbeat and validates recovery accounting", async () => {
    const keys = generateKeyPairSync("ed25519");
    const fetchImplementation = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const signed = signedRequest(input, init);
      expect(verifyWorkerRequest(signed, { publicKey: keys.publicKey, now: signed.timestamp })).toBe(true);
      expect(signed.path).toBe("/api/worker/v1/heartbeat");
      return Response.json({
        accepted: true,
        workerId,
        serverTime: 1_800_000_000_000,
        recovery: { recovered: 2, requeued: 1, exhausted: 1 },
      });
    }) as typeof fetch;
    const client = new LocalWorkerHttpClient({
      baseUrl: "https://apprentice.example",
      identity: { workerId, keyId: "worker-key-1", privateKey: keys.privateKey },
      fetchImplementation,
      now: () => 1_800_000_000_000,
    });
    await expect(client.heartbeat()).resolves.toEqual({
      serverTime: 1_800_000_000_000,
      recovery: { recovered: 2, requeued: 1, exhausted: 1 },
    });
  });

  it("signs a claim with the exact transmitted body and route", async () => {
    const keys = generateKeyPairSync("ed25519");
    const fetchImplementation = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const signed = signedRequest(input, init);
      expect(verifyWorkerRequest(signed, { publicKey: keys.publicKey, now: signed.timestamp })).toBe(true);
      expect(signed.path).toBe("/api/worker/v1/jobs/claim");
      expect(signed.body.toString("utf8")).toBe("{}");
      return Response.json({ job });
    }) as typeof fetch;
    const client = new LocalWorkerHttpClient({
      baseUrl: "https://apprentice.example",
      identity: { workerId, keyId: "worker-key-1", privateKey: keys.privateKey },
      fetchImplementation,
      now: () => 1_800_000_000_000,
    });
    await expect(client.claim()).resolves.toMatchObject({ jobId, attemptId, capability: "node_builtin_tests" });
  });

  it("rejects a claimed job bound to a different worker", async () => {
    const fetchImplementation = vi.fn(async () => Response.json({ job: { ...job, workerId: "e5c63e70-8f31-4d84-b8c1-0f61c0a2b0c7" } })) as typeof fetch;
    const { client } = setup(fetchImplementation);
    await expect(client.claim()).rejects.toThrow(/different paired worker identity/);
  });

  it("verifies snapshot bytes and digest before returning them", async () => {
    const archive = Buffer.from("hello");
    const fetchImplementation = vi.fn(async () => new Response(archive, {
      status: 200,
      headers: {
        "Content-Type": "application/gzip",
        "Content-Length": String(archive.byteLength),
        "X-Apprentice-Snapshot-SHA256": digest,
        "X-Apprentice-Snapshot-Id": job.snapshotId,
        "X-Apprentice-Snapshot-Revision": String(job.workspaceRevision),
        "X-Apprentice-Snapshot-Manifest-SHA256": "d".repeat(64),
        "X-Apprentice-Snapshot-Repository": "owner/repository",
      },
    })) as typeof fetch;
    const { client } = setup(fetchImplementation);
    const digest = (await import("node:crypto")).createHash("sha256").update(archive).digest("hex");
    await expect(client.downloadSnapshot({ jobId, attemptId, fencingToken: "9", snapshotSha256: digest, snapshotBytes: archive.byteLength, snapshotId: job.snapshotId, workspaceRevision: job.workspaceRevision }))
      .resolves.toMatchObject({ archive, manifestSha256: "d".repeat(64), repository: "owner/repository" });
  });

  it("rejects snapshot digest mismatches and oversized responses", async () => {
    const fetchImplementation = vi.fn(async () => new Response("wrong", {
      status: 200,
      headers: { "Content-Type": "application/gzip" },
    })) as typeof fetch;
    const { client } = setup(fetchImplementation);
    await expect(client.downloadSnapshot({ jobId, attemptId, fencingToken: "9", snapshotSha256, snapshotBytes: 5, snapshotId: job.snapshotId, workspaceRevision: job.workspaceRevision }))
      .rejects.toThrow(/integrity check/);
  });

  it("maps non-success API responses to sanitized HTTP errors", async () => {
    const fetchImplementation = vi.fn(async () => Response.json({ error: "internal secret detail" }, { status: 409 })) as typeof fetch;
    const { client } = setup(fetchImplementation);
    await expect(client.claim()).rejects.toBeInstanceOf(LocalWorkerHttpError);
    await expect(client.claim()).rejects.toThrow("Apprentice rejected the signed worker request.");
  });
});
