import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  findActiveTenantMembership: vi.fn(),
  isValidTenantId: vi.fn(),
  withDatabaseTransaction: vi.fn(),
  completeUnrealBridgePairingSession: vi.fn(),
  lockPendingUnrealBridgePairingSession: vi.fn(),
  recordUnrealBridgePairingFailure: vi.fn(),
  matchesUnrealBridgePairingSecret: vi.fn(),
  normalizeUnrealBridgePublicKeyPem: vi.fn(),
  verifyUnrealBridgePairingProof: vi.fn(),
}));

vi.mock("../../../../../../src/auth/neon-managed-auth", () => ({
  authenticateNeonUser: mocks.authenticateNeonUser,
}));
vi.mock("../../../../../../src/db/tenant-memberships", () => ({
  findActiveTenantMembership: mocks.findActiveTenantMembership,
  isValidTenantId: mocks.isValidTenantId,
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
      authorization: "Bearer user-access-token",
      "content-type": "application/json",
      "x-engineering-director-tenant": tenantId,
      ...headers,
    },
    body,
  });
}

describe("POST /api/unreal/bridge/pairing/complete", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject: "user-subject-1" });
    mocks.isValidTenantId.mockReturnValue(true);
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
    mocks.completeUnrealBridgePairingSession.mockResolvedValue(deviceId);
    mocks.recordUnrealBridgePairingFailure.mockResolvedValue(1);
  });

  it("consumes a valid one-time secret and proof to register the device", async () => {
    const res = await POST(request());
    expect(res.status).toBe(201);
    await expect(res.json()).resolves.toEqual({ paired: true, deviceId });
    expect(mocks.lockPendingUnrealBridgePairingSession).toHaveBeenCalledWith(expect.anything(), sessionId);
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
    expect(mocks.lockPendingUnrealBridgePairingSession).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated and cross-origin requests before database access", async () => {
    mocks.authenticateNeonUser.mockResolvedValue(null);
    expect((await POST(request())).status).toBe(401);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();

    mocks.authenticateNeonUser.mockResolvedValue({ userSubject: "user-subject-1" });
    expect((await POST(request(undefined, { origin: "https://attacker.test" }))).status).toBe(403);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("rejects invalid tenant, oversized body, and malformed payload", async () => {
    mocks.isValidTenantId.mockReturnValue(false);
    expect((await POST(request())).status).toBe(400);
    mocks.isValidTenantId.mockReturnValue(true);
    expect((await POST(request(" ".repeat(12 * 1024 + 1)))).status).toBe(413);
    expect((await POST(request("{"))).status).toBe(400);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("fails closed when persistence is unavailable", async () => {
    mocks.withDatabaseTransaction.mockRejectedValue(new Error("database unavailable"));
    expect((await POST(request())).status).toBe(503);
  });
});
