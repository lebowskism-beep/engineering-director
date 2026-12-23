import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  findActiveTenantMembership: vi.fn(),
  isValidTenantId: vi.fn(),
  withDatabaseTransaction: vi.fn(),
  createUnrealBridgePairingSession: vi.fn(),
  createUnrealBridgePairingMaterial: vi.fn(),
  isValidUnrealBridgeDeviceName: vi.fn(),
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
  createUnrealBridgePairingSession: mocks.createUnrealBridgePairingSession,
}));
vi.mock("../../../../../../src/unreal/bridge-pairing", () => ({
  createUnrealBridgePairingMaterial: mocks.createUnrealBridgePairingMaterial,
  isValidUnrealBridgeDeviceName: mocks.isValidUnrealBridgeDeviceName,
}));

import { POST } from "./route";

const tenantId = "10000000-0000-4000-8000-000000000001";
const material = {
  sessionId: "20000000-0000-4000-8000-000000000002",
  pairingSecret: "one-time-secret-value",
  challenge: "a".repeat(43),
  secretHash: Buffer.alloc(32, 9),
  expiresAt: 1_800_000_300_000,
  challengeBytes: Buffer.alloc(32, 7),
};

function request(body = JSON.stringify({ deviceName: "Desktop companion" }), headers: Record<string, string> = {}) {
  return new Request("https://app.example.test/api/unreal/bridge/pairing/start", {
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

describe("POST /api/unreal/bridge/pairing/start", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject: "user-subject-1" });
    mocks.isValidTenantId.mockReturnValue(true);
    mocks.isValidUnrealBridgeDeviceName.mockImplementation((value: unknown) =>
      typeof value === "string" && value.length > 0 && value.length <= 80 && value.trim() === value,
    );
    mocks.createUnrealBridgePairingMaterial.mockReturnValue(material);
    mocks.withDatabaseTransaction.mockImplementation(async (work: (client: unknown) => unknown) =>
      work({ query: vi.fn(), release: vi.fn() }),
    );
    mocks.findActiveTenantMembership.mockResolvedValue({
      tenantId, userSubject: "user-subject-1", role: "owner",
    });
    mocks.createUnrealBridgePairingSession.mockResolvedValue(true);
  });

  it("creates a short-lived pairing and returns the secret exactly once", async () => {
    const res = await POST(request());
    expect(res.status).toBe(201);
    await expect(res.json()).resolves.toEqual({
      sessionId: material.sessionId,
      tenantId,
      pairingSecret: material.pairingSecret,
      challenge: material.challenge,
      deviceName: "Desktop companion",
      expiresAt: material.expiresAt,
      expiresInSeconds: 300,
    });
    expect(mocks.createUnrealBridgePairingSession).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        sessionId: material.sessionId,
        tenantId,
        userSubject: "user-subject-1",
        secretHash: material.secretHash,
        challenge: material.challenge,
        deviceName: "Desktop companion",
        expiresAt: material.expiresAt,
      }),
    );
    const persisted = mocks.createUnrealBridgePairingSession.mock.calls[0]![1] as Record<string, unknown>;
    expect(persisted).not.toHaveProperty("pairingSecret");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("allows only tenant owners and admins to initiate pairing", async () => {
    mocks.findActiveTenantMembership.mockResolvedValue({
      tenantId, userSubject: "user-subject-1", role: "member",
    });
    const res = await POST(request());
    expect(res.status).toBe(403);
    expect(mocks.createUnrealBridgePairingMaterial).toHaveBeenCalledOnce();
    expect(mocks.createUnrealBridgePairingSession).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated and cross-origin requests before database access", async () => {
    mocks.authenticateNeonUser.mockResolvedValue(null);
    expect((await POST(request())).status).toBe(401);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();

    mocks.authenticateNeonUser.mockResolvedValue({ userSubject: "user-subject-1" });
    const crossOrigin = await POST(request(undefined, { origin: "https://attacker.test" }));
    expect(crossOrigin.status).toBe(403);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("returns 429 when the tenant user already has five outstanding pairing sessions", async () => {
    mocks.createUnrealBridgePairingSession.mockResolvedValue(false);
    const res = await POST(request());
    expect(res.status).toBe(429);
    expect(mocks.createUnrealBridgePairingSession).toHaveBeenCalledOnce();
    await expect(res.json()).resolves.toMatchObject({ error: expect.stringContaining("five active pairing sessions") });
  });

  it("requires a valid tenant and a well-formed device name", async () => {
    mocks.isValidTenantId.mockReturnValue(false);
    expect((await POST(request())).status).toBe(400);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();

    mocks.isValidTenantId.mockReturnValue(true);
    mocks.isValidUnrealBridgeDeviceName.mockReturnValue(false);
    expect((await POST(request())).status).toBe(400);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("rejects oversized and malformed request bodies", async () => {
    expect((await POST(request(" ".repeat(4 * 1024 + 1)))).status).toBe(413);
    expect((await POST(request("{"))).status).toBe(400);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("fails closed when tenant membership or persistence is unavailable", async () => {
    mocks.findActiveTenantMembership.mockResolvedValue(null);
    expect((await POST(request())).status).toBe(403);

    mocks.findActiveTenantMembership.mockResolvedValue({
      tenantId, userSubject: "user-subject-1", role: "admin",
    });
    mocks.withDatabaseTransaction.mockRejectedValue(new Error("database unavailable"));
    expect((await POST(request())).status).toBe(503);
  });
});
