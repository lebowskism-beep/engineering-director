import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  findActiveTenantMembership: vi.fn(),
  isValidTenantId: vi.fn(),
  withDatabaseTransaction: vi.fn(),
  insertUnrealBridgePairingChallenge: vi.fn(),
}));

vi.mock("../../../../../../src/auth/neon-managed-auth", () => ({ authenticateNeonUser: mocks.authenticateNeonUser }));
vi.mock("../../../../../../src/db/tenant-memberships", () => ({
  findActiveTenantMembership: mocks.findActiveTenantMembership,
  isValidTenantId: mocks.isValidTenantId,
}));
vi.mock("../../../../../../src/db/transaction", () => ({ withDatabaseTransaction: mocks.withDatabaseTransaction }));
vi.mock("../../../../../../src/db/unreal-bridge-pairing", () => ({
  insertUnrealBridgePairingChallenge: mocks.insertUnrealBridgePairingChallenge,
}));

import { POST } from "./route";

const tenantId = "10000000-0000-4000-8000-000000000001";

function request(headers: Record<string, string> = {}) {
  return new Request("https://app.example.test/api/unreal/bridge/pairing/challenges", {
    method: "POST",
    headers: {
      authorization: "Bearer access-token",
      "x-engineering-director-tenant": tenantId,
      ...headers,
    },
  });
}

describe("POST /api/unreal/bridge/pairing/challenges", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject: "pairing-owner" });
    mocks.isValidTenantId.mockReturnValue(true);
    mocks.withDatabaseTransaction.mockImplementation(async (work: (client: unknown) => unknown) =>
      work({ query: vi.fn(), release: vi.fn() }),
    );
    mocks.findActiveTenantMembership.mockResolvedValue({ tenantId, userSubject: "pairing-owner", role: "owner" });
    mocks.insertUnrealBridgePairingChallenge.mockResolvedValue(undefined);
  });

  it("creates a one-time challenge only for an authenticated tenant member", async () => {
    const res = await POST(request());
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.pairingId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(body.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(body.expiresAt).toEqual(expect.any(Number));
    expect(mocks.insertUnrealBridgePairingChallenge).toHaveBeenCalledOnce();
  });

  it("rejects missing identity, invalid tenant, and inactive membership", async () => {
    mocks.authenticateNeonUser.mockResolvedValue(null);
    expect((await POST(request())).status).toBe(401);
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject: "pairing-owner" });
    mocks.isValidTenantId.mockReturnValue(false);
    expect((await POST(request())).status).toBe(400);
    mocks.isValidTenantId.mockReturnValue(true);
    mocks.findActiveTenantMembership.mockResolvedValue(null);
    expect((await POST(request())).status).toBe(403);
  });

  it("fails closed when challenge persistence is unavailable", async () => {
    mocks.withDatabaseTransaction.mockRejectedValue(new Error("database unavailable"));
    expect((await POST(request())).status).toBe(503);
  });
});
