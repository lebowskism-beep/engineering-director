import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  findActiveTenantMembership: vi.fn(),
  isValidTenantId: vi.fn(),
  withDatabaseTransaction: vi.fn(),
  listActiveUnrealBridgeDevices: vi.fn(),
}));

vi.mock("../../../../../src/auth/neon-managed-auth", () => ({
  authenticateNeonUser: mocks.authenticateNeonUser,
}));
vi.mock("../../../../../src/db/tenant-memberships", () => ({
  findActiveTenantMembership: mocks.findActiveTenantMembership,
  isValidTenantId: mocks.isValidTenantId,
}));
vi.mock("../../../../../src/db/transaction", () => ({
  withDatabaseTransaction: mocks.withDatabaseTransaction,
}));
vi.mock("../../../../../src/db/unreal-bridge", () => ({
  listActiveUnrealBridgeDevices: mocks.listActiveUnrealBridgeDevices,
}));

import { GET } from "./route";

const tenantId = "10000000-0000-4000-8000-000000000001";
const devices = [{
  deviceId: "20000000-0000-4000-8000-000000000002",
  displayName: "Build workstation",
  createdAt: 1_800_000_000_000,
  lastSeenAt: null,
  activeProjectCount: 1,
}];

function request(headers: Record<string, string> = {}) {
  return new Request("https://app.example.test/api/unreal/bridge/devices", {
    method: "GET",
    headers: {
      authorization: "Bearer user-access-token",
      "x-engineering-director-tenant": tenantId,
      ...headers,
    },
  });
}

describe("GET /api/unreal/bridge/devices", () => {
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
    mocks.listActiveUnrealBridgeDevices.mockResolvedValue(devices);
  });

  it("returns active tenant devices without cacheable responses", async () => {
    const res = await GET(request());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ devices, limit: 100 });
    expect(mocks.listActiveUnrealBridgeDevices).toHaveBeenCalledWith(expect.anything(), tenantId);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("denies non-admin members before listing device records", async () => {
    mocks.findActiveTenantMembership.mockResolvedValue({
      tenantId, userSubject: "user-subject-1", role: "member",
    });
    expect((await GET(request())).status).toBe(403);
    expect(mocks.listActiveUnrealBridgeDevices).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated and cross-origin requests before database access", async () => {
    mocks.authenticateNeonUser.mockResolvedValue(null);
    expect((await GET(request())).status).toBe(401);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();

    mocks.authenticateNeonUser.mockResolvedValue({ userSubject: "user-subject-1" });
    expect((await GET(request({ origin: "https://attacker.test" }))).status).toBe(403);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("validates tenant and fails closed when storage is unavailable", async () => {
    mocks.isValidTenantId.mockReturnValue(false);
    expect((await GET(request())).status).toBe(400);
    mocks.isValidTenantId.mockReturnValue(true);
    mocks.withDatabaseTransaction.mockRejectedValue(new Error("database unavailable"));
    expect((await GET(request())).status).toBe(503);
  });
});
