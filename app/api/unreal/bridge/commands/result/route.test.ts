import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isValidTenantId: vi.fn(),
  withDatabaseTransaction: vi.fn(),
  authorizeUnrealBridgeCompanionRequest: vi.fn(),
  finishUnrealBridgeCommand: vi.fn(),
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
  finishUnrealBridgeCommand: mocks.finishUnrealBridgeCommand,
}));

import { POST } from "./route";

const tenantId = "10000000-0000-4000-8000-000000000001";
const deviceId = "20000000-0000-4000-8000-000000000002";
const commandId = "50000000-0000-4000-8000-000000000005";
const projectId = "30000000-0000-4000-8000-000000000003";
const grantId = "40000000-0000-4000-8000-000000000004";
const signedResult = {
  request: {
    protocolVersion: 2,
    requestId: "a31e6c90-4d21-4b76-8c2a-9f10d3e5b7c8",
    deviceId, commandId, projectId, grantId,
    issuedAt: 1_800_000_000_000,
    expiresAt: 1_800_000_030_000,
    nonce: "abcdefghijklmnopqrstuvwxyz0123456789_-",
    command: "report-command-result",
    outcome: {
      status: "completed",
      report: {
        displayName: "My Game",
        fileVersion: 3,
        engineAssociation: "5.4",
        moduleNames: ["Game"],
        pluginNames: ["ModelingTools"],
        localProjectLinked: true,
        descriptorValidated: true,
        metadataOnly: true,
      },
    },
  },
  signature: "a".repeat(86),
};

function request(body: unknown = signedResult, headers: Record<string, string> = {}) {
  return new Request("https://app.example.test/api/unreal/bridge/commands/result", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-engineering-director-tenant": tenantId,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("Unreal companion command results", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isValidTenantId.mockReturnValue(true);
    mocks.withDatabaseTransaction.mockImplementation(async (work: (client: unknown) => unknown) =>
      work({ query: vi.fn(), release: vi.fn() }),
    );
    mocks.authorizeUnrealBridgeCompanionRequest.mockResolvedValue({
      ok: true,
      request: signedResult.request,
    });
    mocks.finishUnrealBridgeCommand.mockResolvedValue(true);
  });

  it("stores a signed completed result for the exact command/project/grant scope", async () => {
    const res = await POST(request());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ accepted: true, commandId, state: "completed" });
    expect(mocks.finishUnrealBridgeCommand).toHaveBeenCalledWith(
      expect.anything(), tenantId, deviceId, commandId, projectId, grantId,
      { ok: true, result: signedResult.request.outcome.report },
    );
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("stores a bounded failed result without accepting caller-supplied details", async () => {
    const requestValue = {
      ...signedResult.request,
      outcome: { status: "failed", failureCode: "local_project_not_linked" },
    };
    mocks.authorizeUnrealBridgeCompanionRequest.mockResolvedValue({ ok: true, request: requestValue });
    const res = await POST(request({ request: requestValue, signature: "b".repeat(86) }));
    expect(res.status).toBe(200);
    expect(mocks.finishUnrealBridgeCommand).toHaveBeenCalledWith(
      expect.anything(), tenantId, deviceId, commandId, projectId, grantId,
      { ok: false, failureCode: "local_project_not_linked" },
    );
  });

  it("rejects a non-result command and a stale or mismatched command lease", async () => {
    mocks.authorizeUnrealBridgeCompanionRequest.mockResolvedValue({
      ok: true, request: { ...signedResult.request, command: "capabilities" },
    });
    expect((await POST(request())).status).toBe(400);
    mocks.authorizeUnrealBridgeCompanionRequest.mockResolvedValue({ ok: true, request: signedResult.request });
    mocks.finishUnrealBridgeCommand.mockResolvedValue(false);
    expect((await POST(request())).status).toBe(409);
  });

  it("rejects invalid tenant, cross-origin, and oversized result bodies before database access", async () => {
    mocks.isValidTenantId.mockReturnValue(false);
    expect((await POST(request())).status).toBe(400);
    mocks.isValidTenantId.mockReturnValue(true);
    expect((await POST(request(signedResult, { origin: "https://attacker.test" }))).status).toBe(403);
    expect((await POST(request({ payload: "x".repeat(21 * 1024) }))).status).toBe(400);
    expect(mocks.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("fails closed on authentication and storage failures", async () => {
    mocks.authorizeUnrealBridgeCompanionRequest.mockResolvedValue({ ok: false, reason: "replayed_request" });
    expect((await POST(request())).status).toBe(409);
    mocks.withDatabaseTransaction.mockRejectedValue(new Error("database unavailable"));
    expect((await POST(request())).status).toBe(503);
  });
});
