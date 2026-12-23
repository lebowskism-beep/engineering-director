import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  isValidTenantId: vi.fn(),
  withDatabaseTransaction: vi.fn(),
  enqueueUnrealBridgeDiscoveryCommand: vi.fn(),
  cancelUnrealBridgeCommand: vi.fn(),
  listUnrealBridgeCommands: vi.fn(),
}));

vi.mock("../../../../../src/auth/neon-managed-auth", () => ({
  authenticateNeonUser: mocks.authenticateNeonUser,
}));
vi.mock("../../../../../src/db/tenant-memberships", () => ({
  isValidTenantId: mocks.isValidTenantId,
}));
vi.mock("../../../../../src/db/transaction", () => ({
  withDatabaseTransaction: mocks.withDatabaseTransaction,
}));
vi.mock("../../../../../src/db/unreal-bridge-commands", () => ({
  enqueueUnrealBridgeDiscoveryCommand: mocks.enqueueUnrealBridgeDiscoveryCommand,
  cancelUnrealBridgeCommand: mocks.cancelUnrealBridgeCommand,
  listUnrealBridgeCommands: mocks.listUnrealBridgeCommands,
}));

import { DELETE, GET, POST } from "./route";

const tenantId = "10000000-0000-4000-8000-000000000001";
const projectId = "30000000-0000-4000-8000-000000000003";
const deviceId = "20000000-0000-4000-8000-000000000002";
const grantId = "40000000-0000-4000-8000-000000000004";
const commandId = "50000000-0000-4000-8000-000000000005";

function request(method: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request("https://app.example.test/api/unreal/bridge/commands", {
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

describe("Unreal companion command management", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject: "owner-subject" });
    mocks.isValidTenantId.mockReturnValue(true);
    mocks.withDatabaseTransaction.mockImplementation(async (work: (client: unknown) => unknown) =>
      work({ query: vi.fn(), release: vi.fn() }),
    );
    mocks.enqueueUnrealBridgeDiscoveryCommand.mockResolvedValue(commandId);
    mocks.cancelUnrealBridgeCommand.mockResolvedValue(true);
    mocks.listUnrealBridgeCommands.mockResolvedValue([{
      commandId, deviceId, projectId, grantId, operation: "project:discover",
      state: "completed", createdAt: 1_800_000_000_000, expiresAt: 1_800_000_120_000,
      finishedAt: 1_800_000_005_000, attempt: 1,
      result: { displayName: "My Game", moduleNames: ["Game"], metadataOnly: true },
      failureCode: null, requestedBySubject: "owner-subject", cancelledBySubject: null,
    }]);
  });

  it("lists recent command results under the authenticated owner/admin tenant", async () => {
    const req = new Request(
      `https://app.example.test/api/unreal/bridge/commands?projectId=${projectId}&limit=10`,
      {
        headers: {
          authorization: "Bearer user-access-token",
          "x-engineering-director-tenant": tenantId,
        },
      },
    );
    const res = await GET(req);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      commands: [expect.objectContaining({
        commandId, projectId, state: "completed",
        result: { displayName: "My Game", moduleNames: ["Game"], metadataOnly: true },
      })],
    });
    expect(mocks.listUnrealBridgeCommands).toHaveBeenCalledWith(
      expect.anything(), tenantId, "owner-subject", projectId, 10,
    );
  });

  it("denies command history to an authenticated non-owner", async () => {
    mocks.listUnrealBridgeCommands.mockResolvedValue(null);
    const req = new Request("https://app.example.test/api/unreal/bridge/commands", {
      headers: {
        authorization: "Bearer user-access-token",
        "x-engineering-director-tenant": tenantId,
      },
    });
    expect((await GET(req)).status).toBe(403);
  });

  it("rejects malformed command history filters before querying", async () => {
    const req = new Request("https://app.example.test/api/unreal/bridge/commands?projectId=bad&limit=100", {
      headers: {
        authorization: "Bearer user-access-token",
        "x-engineering-director-tenant": tenantId,
      },
    });
    expect((await GET(req)).status).toBe(400);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("queues only a scoped read-only discovery command", async () => {
    const res = await POST(request("POST", { projectId, deviceId, grantId }));
    expect(res.status).toBe(202);
    const body = await res.json() as Record<string, unknown>;
    expect(body).toMatchObject({ queued: true, commandId, expiresInMs: 120000 });
    expect(mocks.enqueueUnrealBridgeDiscoveryCommand).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tenantId, projectId, deviceId, grantId, requestedBySubject: "owner-subject",
        commandId: expect.stringMatching(/^[0-9a-f-]{36}$/i),
      }),
    );
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("rejects extra fields and malformed IDs before opening a transaction", async () => {
    expect((await POST(request("POST", { projectId, deviceId, grantId, operation: "shell" }))).status).toBe(400);
    expect((await POST(request("POST", { projectId: "bad", deviceId, grantId }))).status).toBe(400);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("fails closed when the owner/admin, project, device, or grant scope is unavailable", async () => {
    mocks.enqueueUnrealBridgeDiscoveryCommand.mockResolvedValue(null);
    expect((await POST(request("POST", { projectId, deviceId, grantId }))).status).toBe(403);
    mocks.withDatabaseTransaction.mockRejectedValue(new Error("database unavailable"));
    expect((await POST(request("POST", { projectId, deviceId, grantId }))).status).toBe(503);
  });

  it("cancels only a valid command ID under the authenticated tenant", async () => {
    const res = await DELETE(request("DELETE", { commandId }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ cancelled: true, commandId });
    expect(mocks.cancelUnrealBridgeCommand).toHaveBeenCalledWith(
      expect.anything(), tenantId, commandId, "owner-subject",
    );
  });

  it("rejects invalid cancellation and reports terminal or unauthorized commands", async () => {
    expect((await DELETE(request("DELETE", { commandId, force: true }))).status).toBe(400);
    mocks.cancelUnrealBridgeCommand.mockResolvedValue(false);
    expect((await DELETE(request("DELETE", { commandId }))).status).toBe(404);
  });

  it("rejects unauthenticated and cross-origin requests", async () => {
    mocks.authenticateNeonUser.mockResolvedValue(null);
    expect((await POST(request("POST", { projectId, deviceId, grantId }))).status).toBe(401);
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject: "owner-subject" });
    expect((await POST(request("POST", { projectId, deviceId, grantId }, { origin: "https://attacker.test" }))).status).toBe(403);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });
});
