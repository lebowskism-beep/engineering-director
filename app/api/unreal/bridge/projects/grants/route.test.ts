import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  findActiveTenantMembership: vi.fn(),
  isValidTenantId: vi.fn(),
  withDatabaseTransaction: vi.fn(),
  grantUnrealBridgeProjectDiscovery: vi.fn(),
  revokeUnrealBridgeProjectDiscovery: vi.fn(),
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
  grantUnrealBridgeProjectDiscovery: mocks.grantUnrealBridgeProjectDiscovery,
  revokeUnrealBridgeProjectDiscovery: mocks.revokeUnrealBridgeProjectDiscovery,
}));

import { DELETE, POST } from "./route";

const tenantId = "10000000-0000-4000-8000-000000000001";
const projectId = "30000000-0000-4000-8000-000000000003";
const grantId = "40000000-0000-4000-8000-000000000004";

function request(method: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request("https://app.example.test/api/unreal/bridge/projects/grants", {
    method,
    headers: {
      authorization: "Bearer user-access-token",
      "content-type": "application/json",
      "x-engineering-director-tenant": tenantId,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("project discovery capability grants", () => {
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
    mocks.grantUnrealBridgeProjectDiscovery.mockResolvedValue(grantId);
    mocks.revokeUnrealBridgeProjectDiscovery.mockResolvedValue(true);
  });

  it("grants only read-only discovery to an owner/admin", async () => {
    const res = await POST(request("POST", { projectId }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      granted: true, capability: "project:discover", grantId,
    });
    expect(mocks.grantUnrealBridgeProjectDiscovery).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tenantId, projectId, grantedBySubject: "user-subject-1" }),
    );
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("revokes only the specified discovery grant", async () => {
    const res = await DELETE(request("DELETE", { projectId, grantId }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      revoked: true, capability: "project:discover", grantId,
    });
    expect(mocks.revokeUnrealBridgeProjectDiscovery).toHaveBeenCalledWith(
      expect.anything(), tenantId, projectId, grantId, "user-subject-1",
    );
  });

  it("denies non-admin members before touching grant storage", async () => {
    mocks.findActiveTenantMembership.mockResolvedValue({
      tenantId, userSubject: "user-subject-1", role: "member",
    });
    expect((await POST(request("POST", { projectId }))).status).toBe(403);
    expect((await DELETE(request("DELETE", { projectId, grantId }))).status).toBe(403);
    expect(mocks.grantUnrealBridgeProjectDiscovery).not.toHaveBeenCalled();
    expect(mocks.revokeUnrealBridgeProjectDiscovery).not.toHaveBeenCalled();
  });

  it("rejects malformed, extra, and oversized request bodies", async () => {
    expect((await POST(request("POST", { projectId, capability: "project:write" }))).status).toBe(400);
    expect((await DELETE(request("DELETE", { projectId, grantId, capability: "project:write" }))).status).toBe(400);
    expect((await POST(new Request("https://app.example.test/api/unreal/bridge/projects/grants", {
      method: "POST",
      headers: { authorization: "Bearer x", "x-engineering-director-tenant": tenantId },
      body: " ".repeat(1025),
    }))).status).toBe(413);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated and cross-origin requests", async () => {
    mocks.authenticateNeonUser.mockResolvedValue(null);
    expect((await POST(request("POST", { projectId }))).status).toBe(401);
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject: "user-subject-1" });
    expect((await POST(request("POST", { projectId }, { origin: "https://attacker.test" }))).status).toBe(403);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("returns not found for projects or grants outside the tenant and fails closed on storage errors", async () => {
    mocks.grantUnrealBridgeProjectDiscovery.mockResolvedValue(null);
    expect((await POST(request("POST", { projectId }))).status).toBe(404);
    mocks.revokeUnrealBridgeProjectDiscovery.mockResolvedValue(false);
    expect((await DELETE(request("DELETE", { projectId, grantId }))).status).toBe(404);
    mocks.withDatabaseTransaction.mockRejectedValue(new Error("database unavailable"));
    expect((await POST(request("POST", { projectId }))).status).toBe(503);
  });
});
