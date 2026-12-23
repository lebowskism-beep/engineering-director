import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isValidTenantId: vi.fn(),
  withDatabaseTransaction: vi.fn(),
  authorizeUnrealBridgeCompanionRequest: vi.fn(),
  findActiveUnrealBridgeProjectForDevice: vi.fn(),
}));

vi.mock("../../../../../../src/db/tenant-memberships", () => ({
  isValidTenantId: mocks.isValidTenantId,
}));
vi.mock("../../../../../../src/db/transaction", () => ({
  withDatabaseTransaction: mocks.withDatabaseTransaction,
}));
vi.mock("../../../../../../src/unreal/bridge-authorization", () => ({
  authorizeUnrealBridgeCompanionRequest: mocks.authorizeUnrealBridgeCompanionRequest,
}));
vi.mock("../../../../../../src/db/unreal-bridge", () => ({
  findActiveUnrealBridgeProjectForDevice: mocks.findActiveUnrealBridgeProjectForDevice,
}));

import { POST } from "./route";

const tenantId = "10000000-0000-4000-8000-000000000001";
const deviceId = "20000000-0000-4000-8000-000000000002";
const projectId = "30000000-0000-4000-8000-000000000003";
const grantId = "40000000-0000-4000-8000-000000000004";
const requestEnvelope = {
  request: {
    protocolVersion: 2,
    requestId: "a31e6c90-4d21-4b76-8c2a-9f10d3e5b7c8",
    deviceId,
    issuedAt: 1_800_000_000_000,
    expiresAt: 1_800_000_030_000,
    nonce: "abcdefghijklmnopqrstuvwxyz0123456789_-",
    command: "discover-registered-project",
    projectId,
    grantId,
  },
  signature: "a".repeat(86),
};

function request(body: string = JSON.stringify(requestEnvelope), headers: Record<string, string> = {}) {
  return new Request("https://app.example.test/api/unreal/bridge/projects/discover", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-engineering-director-tenant": tenantId,
      ...headers,
    },
    body,
  });
}

describe("POST /api/unreal/bridge/projects/discover", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isValidTenantId.mockReturnValue(true);
    mocks.withDatabaseTransaction.mockImplementation(async (work: (client: unknown) => unknown) =>
      work({ query: vi.fn(), release: vi.fn() }),
    );
    mocks.authorizeUnrealBridgeCompanionRequest.mockResolvedValue({
      ok: true,
      request: requestEnvelope.request,
    });
    mocks.findActiveUnrealBridgeProjectForDevice.mockResolvedValue({
      projectId,
      deviceId,
      displayName: "My Unreal Game",
      registeredAt: 1_800_000_000_000,
    });
  });

  it("returns only metadata after signed device and read-only grant authorization", async () => {
    const res = await POST(request());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      discovered: true,
      projectId,
      deviceId,
      displayName: "My Unreal Game",
      registeredAt: 1_800_000_000_000,
    });
    expect(mocks.authorizeUnrealBridgeCompanionRequest).toHaveBeenCalledWith(
      expect.anything(), tenantId, requestEnvelope,
    );
    expect(mocks.findActiveUnrealBridgeProjectForDevice).toHaveBeenCalledWith(
      expect.anything(), tenantId, deviceId, projectId,
    );
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const result = await res.json().catch(() => null);
    expect(result).not.toHaveProperty("projectPath");
  });

  it("rejects invalid tenant and cross-origin requests before database access", async () => {
    mocks.isValidTenantId.mockReturnValue(false);
    expect((await POST(request())).status).toBe(400);
    mocks.isValidTenantId.mockReturnValue(true);
    expect((await POST(request(undefined, { origin: "https://attacker.test" }))).status).toBe(403);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("rejects oversized and malformed bodies", async () => {
    expect((await POST(request(" ".repeat(20 * 1024 + 1))).status).toBe(413);
    expect((await POST(request("{"))).status).toBe(400);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("accepts only the signed project-discovery command", async () => {
    mocks.authorizeUnrealBridgeCompanionRequest.mockResolvedValue({
      ok: true,
      request: { ...requestEnvelope.request, command: "capabilities" },
    });
    expect((await POST(request())).status).toBe(400);
    expect(mocks.findActiveUnrealBridgeProjectForDevice).not.toHaveBeenCalled();
  });

  it.each([
    ["invalid_tenant", 400],
    ["invalid_envelope", 400],
    ["device_not_authorized", 403],
    ["grant_denied", 403],
    ["invalid_signature", 401],
    ["replayed_request", 409],
    ["storage_unavailable", 503],
    ["invalid_actor", 400],
  ] as const)("maps authorization failure %s to a safe response", async (reason, status) => {
    mocks.authorizeUnrealBridgeCompanionRequest.mockResolvedValue({ ok: false, reason });
    const res = await POST(request());
    expect(res.status).toBe(status);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.findActiveUnrealBridgeProjectForDevice).not.toHaveBeenCalled();
  });

  it("returns 404 when the requested project is not active on this device", async () => {
    mocks.findActiveUnrealBridgeProjectForDevice.mockResolvedValue(null);
    expect((await POST(request())).status).toBe(404);
  });

  it("fails closed when discovery storage is unavailable", async () => {
    mocks.withDatabaseTransaction.mockRejectedValue(new Error("database unavailable"));
    expect((await POST(request())).status).toBe(503);
  });
});
