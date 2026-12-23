import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isValidTenantId: vi.fn(),
  withDatabaseTransaction: vi.fn(),
  authorizeUnrealBridgeCompanionRequest: vi.fn(),
  claimUnrealBridgeCommand: vi.fn(),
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
vi.mock("../../../../../../src/db/unreal-bridge-commands", () => ({
  claimUnrealBridgeCommand: mocks.claimUnrealBridgeCommand,
}));

import { POST } from "./route";

const tenantId = "10000000-0000-4000-8000-000000000001";
const deviceId = "20000000-0000-4000-8000-000000000002";
const commandId = "50000000-0000-4000-8000-000000000005";
const projectId = "30000000-0000-4000-8000-000000000003";
const grantId = "40000000-0000-4000-8000-000000000004";

function request(body: unknown, headers: Record<string, string> = {}) {
  return new Request("https://app.example.test/api/unreal/bridge/commands/poll", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-engineering-director-tenant": tenantId,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("Unreal companion command polling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isValidTenantId.mockReturnValue(true);
    mocks.withDatabaseTransaction.mockImplementation(async (work: (client: unknown) => unknown) =>
      work({ query: vi.fn(), release: vi.fn() }),
    );
    mocks.authorizeUnrealBridgeCompanionRequest.mockResolvedValue({
      ok: true,
      request: { command: "poll-commands", deviceId },
    });
    mocks.claimUnrealBridgeCommand.mockResolvedValue({
      commandId, projectId, grantId, operation: "project:discover", expiresAt: 1_900_000_000_000, attempt: 1,
    });
  });

  it("authenticates a signed device poll and returns only a typed scoped command", async () => {
    const res = await POST(request({ request: { command: "poll-commands" }, signature: "signed" }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      polled: true,
      commands: [{ commandId, projectId, grantId, operation: "project:discover", expiresAt: 1_900_000_000_000, attempt: 1 }],
    });
    expect(mocks.authorizeUnrealBridgeCompanionRequest).toHaveBeenCalledWith(
      expect.anything(), tenantId, { request: { command: "poll-commands" }, signature: "signed" },
    );
    expect(mocks.claimUnrealBridgeCommand).toHaveBeenCalledWith(expect.anything(), tenantId, deviceId);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("returns an empty command list when no work is available", async () => {
    mocks.claimUnrealBridgeCommand.mockResolvedValue(null);
    const res = await POST(request({ request: { command: "poll-commands" }, signature: "signed" }));
    await expect(res.json()).resolves.toEqual({ polled: true, commands: [] });
  });

  it("rejects non-capabilities signed requests and failed authentication", async () => {
    mocks.authorizeUnrealBridgeCompanionRequest.mockResolvedValue({
      ok: true, request: { command: "register-project", deviceId },
    });
    expect((await POST(request({}))).status).toBe(400);
    mocks.authorizeUnrealBridgeCompanionRequest.mockResolvedValue({
      ok: false, reason: "replayed_request",
    });
    expect((await POST(request({}))).status).toBe(409);
    expect(mocks.claimUnrealBridgeCommand).not.toHaveBeenCalled();
  });

  it("rejects invalid tenant, malformed bodies, and cross-origin requests", async () => {
    mocks.isValidTenantId.mockReturnValue(false);
    expect((await POST(request({}))).status).toBe(400);
    mocks.isValidTenantId.mockReturnValue(true);
    expect((await POST(request({}, { origin: "https://attacker.test" }))).status).toBe(403);
    expect((await POST(request("x".repeat(25_000)))).status).toBe(400);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("fails closed when database or queue operations are unavailable", async () => {
    mocks.withDatabaseTransaction.mockRejectedValue(new Error("database unavailable"));
    expect((await POST(request({}))).status).toBe(503);
  });
});
