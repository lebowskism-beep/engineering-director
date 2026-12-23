import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  findActiveTenantMembership: vi.fn(),
  isValidTenantId: vi.fn(),
  withDatabaseTransaction: vi.fn(),
  completeUnrealBridgePairing: vi.fn(),
  verifyUnrealBridgePairingProof: vi.fn(),
}));

vi.mock("../../../../../../src/auth/neon-managed-auth", () => ({ authenticateNeonUser: mocks.authenticateNeonUser }));
vi.mock("../../../../../../src/db/tenant-memberships", () => ({
  findActiveTenantMembership: mocks.findActiveTenantMembership,
  isValidTenantId: mocks.isValidTenantId,
}));
vi.mock("../../../../../../src/db/transaction", () => ({ withDatabaseTransaction: mocks.withDatabaseTransaction }));
vi.mock("../../../../../../src/db/unreal-bridge-pairing", () => ({
  completeUnrealBridgePairing: mocks.completeUnrealBridgePairing,
}));
vi.mock("../../../../../../src/unreal/bridge-pairing", () => ({
  verifyUnrealBridgePairingProof: mocks.verifyUnrealBridgePairingProof,
}));

import { POST } from "./route";

const tenantId = "10000000-0000-4000-8000-000000000001";
const deviceId = "20000000-0000-4000-8000-000000000002";
const proof = {
  pairingId: "30000000-0000-4000-8000-000000000003",
  challenge: "a".repeat(43),
  deviceId,
  publicKeyPem: "-----BEGIN PUBLIC KEY-----\n" + "a".repeat(100) + "\n-----END PUBLIC KEY-----",
  signature: "b".repeat(86),
};

function request(body: string = JSON.stringify(proof)) {
  return new Request("https://app.example.test/api/unreal/bridge/pairing/complete", {
    method: "POST",
    headers: {
      authorization: "Bearer access-token",
      "content-type": "application/json",
      "x-engineering-director-tenant": tenantId,
    },
    body,
  });
}

describe("POST /api/unreal/bridge/pairing/complete", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject: "pairing-owner" });
    mocks.isValidTenantId.mockReturnValue(true);
    mocks.withDatabaseTransaction.mockImplementation(async (work: (client: unknown) => unknown) =>
      work({ query: vi.fn(), release: vi.fn() }),
    );
    mocks.findActiveTenantMembership.mockResolvedValue({ tenantId, userSubject: "pairing-owner", role: "owner" });
    mocks.verifyUnrealBridgePairingProof.mockReturnValue({
      ok: true, pairingId: proof.pairingId, deviceId, challengeHash: "a".repeat(64), publicKeyPem: proof.publicKeyPem,
    });
    mocks.completeUnrealBridgePairing.mockResolvedValue(true);
  });

  it("pairs only after membership and proof verification", async () => {
    const res = await POST(request());
    expect(res.status).toBe(201);
    await expect(res.json()).resolves.toEqual({ paired: true, deviceId });
    expect(mocks.completeUnrealBridgePairing).toHaveBeenCalledOnce();
  });

  it("rejects unauthenticated, malformed, oversized, and invalid proof requests", async () => {
    mocks.authenticateNeonUser.mockResolvedValue(null);
    expect((await POST(request())).status).toBe(401);
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject: "pairing-owner" });
    expect((await POST(request("{"))).status).toBe(400);
    expect((await POST(request(" ".repeat(12 * 1024 + 1)))).status).toBe(413);
    mocks.verifyUnrealBridgePairingProof.mockReturnValue({ ok: false, reason: "invalid_pairing_proof" });
    expect((await POST(request())).status).toBe(401);
  });

  it("rejects missing membership and replayed or expired challenges", async () => {
    mocks.findActiveTenantMembership.mockResolvedValue(null);
    expect((await POST(request())).status).toBe(403);
    mocks.findActiveTenantMembership.mockResolvedValue({ tenantId, userSubject: "pairing-owner", role: "owner" });
    mocks.completeUnrealBridgePairing.mockResolvedValue(false);
    expect((await POST(request())).status).toBe(409);
  });

  it("fails closed on persistence failures", async () => {
    mocks.withDatabaseTransaction.mockRejectedValue(new Error("database unavailable"));
    expect((await POST(request())).status).toBe(503);
  });
});
