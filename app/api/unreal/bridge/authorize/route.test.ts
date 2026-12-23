import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  findActiveTenantMembership: vi.fn(),
  isValidTenantId: vi.fn(),
  withDatabaseTransaction: vi.fn(),
  authorizeUnrealBridgeRequest: vi.fn(),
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
vi.mock("../../../../../src/unreal/bridge-authorization", () => ({
  authorizeUnrealBridgeRequest: mocks.authorizeUnrealBridgeRequest,
}));

import { POST } from "./route";

const tenantId = "10000000-0000-4000-8000-000000000001";
const payload = {
  request: {
    protocolVersion: 2,
    requestId: "a31e6c90-4d21-4b76-8c2a-9f10d3e5b7c8",
    deviceId: "20000000-0000-4000-8000-000000000002",
    issuedAt: 1_800_000_000_000,
    expiresAt: 1_800_000_030_000,
    nonce: "abcdefghijklmnopqrstuvwxyz0123456789_-",
    command: "capabilities",
  },
  signature: "a".repeat(86),
};

function request(body: string = JSON.stringify(payload), headers: Record<string, string> = {}) {
  return new Request("https://app.example.test/api/unreal/bridge/authorize", {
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

describe("POST /api/unreal/bridge/authorize", () => {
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
    mocks.authorizeUnrealBridgeRequest.mockResolvedValue({
      ok: true, request: payload.request,
    });
  });

  it("authorizes only after authentication, membership, and signed-request checks", async () => {
    const res = await POST(request());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      authorized: true,
      requestId: payload.request.requestId,
      command: "capabilities",
    });
    expect(mocks.withDatabaseTransaction).toHaveBeenCalledOnce();
    expect(mocks.findActiveTenantMembership).toHaveBeenCalledWith(
      expect.anything(), tenantId, "user-subject-1",
    );
    expect(mocks.authorizeUnrealBridgeRequest).toHaveBeenCalledWith(
      expect.anything(), tenantId, "user-subject-1", payload,
    );
  });

  it("rejects unauthenticated and cross-origin requests before database access", async () => {
    mocks.authenticateNeonUser.mockResolvedValue(null);
    expect((await POST(request())).status).toBe(401);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();

    const crossOrigin = await POST(request(JSON.stringify(payload), { origin: "https://attacker.test" }));
    expect(crossOrigin.status).toBe(403);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("requires a valid tenant and active membership", async () => {
    mocks.isValidTenantId.mockReturnValue(false);
    expect((await POST(request())).status).toBe(400);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();

    mocks.isValidTenantId.mockReturnValue(true);
    mocks.findActiveTenantMembership.mockResolvedValue(null);
    const res = await POST(request());
    expect(res.status).toBe(403);
    expect(mocks.authorizeUnrealBridgeRequest).not.toHaveBeenCalled();
  });

  it("rejects oversized and malformed request bodies", async () => {
    const oversized = await POST(request(" ".repeat(20 * 1024 + 1)));
    expect(oversized.status).toBe(413);
    const invalid = await POST(request("{"));
    expect(invalid.status).toBe(400);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it.each([
    ["invalid_actor", 400],
    ["invalid_signature", 401],
    ["device_not_authorized", 403],
    ["grant_denied", 403],
    ["replayed_request", 409],
    ["storage_unavailable", 503],
  ] as const)("maps %s to a safe HTTP response", async (reason, status) => {
    mocks.authorizeUnrealBridgeRequest.mockResolvedValue({ ok: false, reason });
    const res = await POST(request());
    expect(res.status).toBe(status);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.text()).not.toContain("publicKeyPem");
  });

  it("fails closed when the authorization database transaction is unavailable", async () => {
    mocks.withDatabaseTransaction.mockRejectedValue(new Error("database unavailable"));
    expect((await POST(request())).status).toBe(503);
  });
});
