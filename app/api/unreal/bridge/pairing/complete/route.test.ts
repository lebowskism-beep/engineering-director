import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findActiveTenantMembership: vi.fn(),
  withDatabaseTransaction: vi.fn(),
  completeUnrealBridgePairingSession: vi.fn(),
  lockPendingUnrealBridgePairingSession: vi.fn(),
  recordUnrealBridgePairingFailure: vi.fn(),
  matchesUnrealBridgePairingSecret: vi.fn(),
  normalizeUnrealBridgePublicKeyPem: vi.fn(),
  verifyUnrealBridgePairingProof: vi.fn(),
}));

vi.mock("../../../../../../src/db/tenant-memberships", () => ({
  findActiveTenantMembership: mocks.findActiveTenantMembership,
}));
vi.mock("../../../../../../src/db/transaction", () => ({
  withDatabaseTransaction: mocks.withDatabaseTransaction,
}));
vi.mock("../../../../../../src/db/unreal-bridge-pairing", () => ({
  completeUnrealBridgePairingSession: mocks.completeUnrealBridgePairingSession,
  lockPendingUnrealBridgePairingSession: mocks.lockPendingUnrealBridgePairingSession,
  recordUnrealBridgePairingFailure: mocks.recordUnrealBridgePairingFailure,
}));
vi.mock("../../../../../../src/unreal/bridge-pairing", () => ({
  matchesUnrealBridgePairingSecret: mocks.matchesUnrealBridgePairingSecret,
  normalizeUnrealBridgePublicKeyPem: mocks.normalizeUnrealBridgePublicKeyPem,
  verifyUnrealBridgePairingProof: mocks.verifyUnrealBridgePairingProof,
}));

import { POST } from "./route";

const tenantId = "10000000-0000-4000-8000-000000000001";
const sessionId = "20000000-0000-4000-8000-000000000002";
const deviceId = "30000000-0000-4000-8000-000000000003";
const publicKeyPem = "-----BEGIN PUBLIC KEY-----\n" + "A".repeat(44) + "\n-----END PUBLIC KEY-----";
const payload = {
  sessionId,
  pairingSecret: "one-time-secret",
  publicKeyPem,
  proofSignature: "proof-signature",
};

function request(body = JSON.stringify(payload), headers: Record<string, string> = {}) {
  return new Request("https://app.example.test/api/unreal/bridge/pairing/complete", {
    method: "POST",
    headers: {
        "content-type": "application/json",
      ...headers,
    },
    body,
  });
}

describe("POST /api/unreal/bridge/pairing/complete", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.withDatabaseTransaction.mockImplementation(async (work: (client: unknown) => unknown) =>
      work({ query: vi.fn(), release: vi.fn() }),
    );
    mocks.findActiveTenantMembership.mockResolvedValue({
      tenantId, userSubject: "user-subject-1", role: "owner",
    });
    mocks.lockPendingUnrealBridgePairingSession.mockResolvedValue({
      sessionId, tenantId, userSubject: "user-subject-1",
      secretHash: Buffer.alloc(32, 1), challenge: "challenge",
      deviceName: "Desktop companion", expiresAt: Date.now() + 60_000, failedAttempts: 0,
    });
    mocks.matchesUnrealBridgePairingSecret.mockReturnValue(true);
    mocks.normalizeUnrealBridgePublicKeyPem.mockReturnValue(publicKeyPem);
    mocks.verifyUnrealBridgePairingProof.mockReturnValue(true);
    mocks.completeUnrealBridgePairingSession.mockResolvedValue({ deviceId, tenantId });
    mocks.recordUnrealBridgePairingFailure.mockResolvedValue(1);
  });

  it("consumes a valid one-time secret and proof to register the device", async () => {
    const res = await POST(request());
    expect(res.status).toBe(201);
    await expect(res.json()).resolves.toEqual({ paired: true, deviceId, tenantId });
    expect(mocks.lockPendingUnrealBridgePairingSession).toHaveBeenCalledWith(expect.anything(), sessionId);
    expect(mocks.findActiveTenantMembership).toHaveBeenCalledWith(expect.anything(), tenantId, "user-subject-1");
    expect(mocks.matchesUnrealBridgePairingSecret).toHaveBeenCalledWith(
      payload.pairingSecret, expect.any(Buffer),
    );
    expect(mocks.verifyUnrealBridgePairingProof).toHaveBeenCalledWith(
      sessionId, "challenge", payload.proofSignature, publicKeyPem,
    );
    expect(mocks.completeUnrealBridgePairingSession).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ sessionId, publicKeyPem }),
    );
    expect(mocks.recordUnrealBridgePairingFailure).not.toHaveBeenCalled();
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("increments the failed-attempt counter when the secret or proof is invalid", async () => {
    mocks.matchesUnrealBridgePairingSecret.mockReturnValue(false);
    const res = await POST(request());
    expect(res.status).toBe(409);
    expect(mocks.recordUnrealBridgePairingFailure).toHaveBeenCalledWith(expect.anything(), sessionId);
    expect(mocks.completeUnrealBridgePairingSession).not.toHaveBeenCalled();
  });

  it("rejects missing, expired, consumed, and locked sessions without registering a device", async () => {
    mocks.lockPendingUnrealBridgePairingSession.mockResolvedValue(null);
    expect((await POST(request())).status).toBe(409);
    expect(mocks.completeUnrealBridgePairingSession).not.toHaveBeenCalled();
  });

  it("requires an active owner or admin in the selected tenant", async () => {
    mocks.findActiveTenantMembership.mockResolvedValue({
      tenantId, userSubject: "user-subject-1", role: "member",
    });
    expect((await POST(request())).status).toBe(403);
    expect(mocks.lockPendingUnrealBridgePairingSession).toHaveBeenCalledWith(expect.anything(), sessionId);
  });

  it("allows a native companion to claim without a user token or tenant header", async () => {
    const res = await POST(request(JSON.stringify(payload), { "content-type": "application/json" }));
    expect(res.status).toBe(201);
    expect(mocks.findActiveTenantMembership).toHaveBeenCalledWith(expect.anything(), tenantId, "user-subject-1");
  });

  it("rejects cross-origin browser requests before database access", async () => {
    expect((await POST(request(undefined, { origin: "https://attacker.test" }))).status).toBe(403);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("rejects oversized body and malformed payload", async () => {
    expect((await POST(request(" ".repeat(12 * 1024 + 1)))).status).toBe(413);
    expect((await POST(request("{"))).status).toBe(400);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("fails closed when persistence is unavailable", async () => {
    mocks.withDatabaseTransaction.mockRejectedValue(new Error("database unavailable"));
    expect((await POST(request())).status).toBe(503);
  });
});
