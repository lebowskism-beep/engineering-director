import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  findActiveTenantMembership: vi.fn(),
  isValidTenantId: vi.fn(),
  withDatabaseTransaction: vi.fn(),
  revokeUnrealBridgeDevice: vi.fn(),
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
vi.mock("../../../../../../src/db/unreal-bridge", () => ({
  revokeUnrealBridgeDevice: mocks.revokeUnrealBridgeDevice,
}));

import { POST } from "./route";

const tenantId = "10000000-0000-4000-8000-000000000001";
const deviceId = "20000000-0000-4000-8000-000000000002";

function request(body = JSON.stringify({ deviceId }), headers: Record<string, string> = {}) {
  return new Request("https://app.example.test/api/unreal/bridge/devices/revoke", {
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

describe("POST /api/unreal/bridge/devices/revoke", () => {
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
    mocks.revokeUnrealBridgeDevice.mockResolvedValue(true);
  });

  it("revokes a device only after owner/admin membership is verified", async () => {
    const res = await POST(request());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ revoked: true, deviceId });
    expect(mocks.revokeUnrealBridgeDevice).toHaveBeenCalledWith(expect.anything(), tenantId, deviceId);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("denies non-admin members and does not touch device records", async () => {
    mocks.findActiveTenantMembership.mockResolvedValue({
      tenantId, userSubject: "user-subject-1", role: "member",
    });
    expect((await POST(request())).status).toBe(403);
    expect(mocks.revokeUnrealBridgeDevice).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated and cross-origin requests before database access", async () => {
    mocks.authenticateNeonUser.mockResolvedValue(null);
    expect((await POST(request())).status).toBe(401);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();

    mocks.authenticateNeonUser.mockResolvedValue({ userSubject: "user-subject-1" });
    expect((await POST(request(undefined, { origin: "https://attacker.test" }))).status).toBe(403);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("validates tenant, device ID, and bounded JSON body", async () => {
    mocks.isValidTenantId.mockReturnValue(false);
    expect((await POST(request())).status).toBe(400);
    mocks.isValidTenantId.mockReturnValue(true);
    expect((await POST(request(JSON.stringify({ deviceId: "bad" })))).status).toBe(400);
    expect((await POST(request(" ".repeat(1025)))).status).toBe(413);
    expect((await POST(request("{"))).status).toBe(400);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("returns not found for an already revoked or missing device", async () => {
    mocks.revokeUnrealBridgeDevice.mockResolvedValue(false);
    expect((await POST(request())).status).toBe(404);
  });

  it("fails closed when tenant authorization or storage is unavailable", async () => {
    mocks.findActiveTenantMembership.mockResolvedValue(null);
    expect((await POST(request())).status).toBe(403);
    mocks.findActiveTenantMembership.mockResolvedValue({
      tenantId, userSubject: "user-subject-1", role: "admin",
    });
    mocks.withDatabaseTransaction.mockRejectedValue(new Error("database unavailable"));
    expect((await POST(request())).status).toBe(503);
  });
});
