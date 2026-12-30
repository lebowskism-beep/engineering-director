import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockAuthenticate, mockWorkspaceTransaction, mockQuery } = vi.hoisted(() => ({
  mockAuthenticate: vi.fn(),
  mockWorkspaceTransaction: vi.fn(),
  mockQuery: vi.fn(),
}));

vi.mock("../../../../../../../src/auth/neon-managed-auth.js", () => ({
  authenticateNeonUser: mockAuthenticate,
}));
vi.mock("../../../../../../../src/db/workspace-transaction.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../../../../src/db/workspace-transaction.js")>();
  return { ...actual, withAuthenticatedWorkspaceTransaction: mockWorkspaceTransaction };
});

import { POST } from "./route.js";

const tenantId = "14000000-0000-4000-8000-000000000041";
const workspaceId = "24000000-0000-4000-8000-000000000041";
const runtimeId = "44000000-0000-4000-8000-000000000041";
const grantId = "64000000-0000-4000-8000-000000000041";

function request(body: unknown, bearer = true): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (bearer) headers.set("authorization", "Bearer test-token");
  return new Request(`https://engineering-director.test/api/workspaces/${workspaceId}/axiom-runtimes/${runtimeId}/grants`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function validBody() {
  return {
    capabilities: ["message.send", "message.receive"],
    expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
  };
}

describe("Axiom workspace grant approval route", () => {
  beforeEach(() => {
    mockAuthenticate.mockReset().mockResolvedValue({ userSubject: "verified-owner" });
    mockQuery.mockReset().mockResolvedValue({
      rows: [{
        grantId, runtimeId, tenantId, workspaceId,
        capabilities: ["message.send", "message.receive"],
        approvedBySubject: "verified-owner",
        status: "active",
        expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
      }],
    });
    mockWorkspaceTransaction.mockReset().mockImplementation(async (_scope, work) =>
      work({ query: mockQuery }, { tenantId, workspaceId, userSubject: "verified-owner", role: "owner", status: "active" }),
    );
  });

  it("creates an explicit, exact-scope mailbox grant", async () => {
    const response = await POST(request(validBody()), { params: Promise.resolve({ workspaceId, runtimeId }) });
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      granted: true,
      grant: { grantId, runtimeId, tenantId, workspaceId, capabilities: ["message.send", "message.receive"], status: "active" },
    });
    expect(String(mockQuery.mock.calls[0]?.[0])).toContain("operator_create_workspace_grant");
    expect(mockQuery.mock.calls[0]?.[1]).toEqual([
      tenantId, workspaceId, runtimeId, ["message.send", "message.receive"], expect.any(String),
    ]);
  });

  it("denies members before calling the grant function", async () => {
    mockWorkspaceTransaction.mockImplementationOnce(async (_scope, work) =>
      work({ query: mockQuery }, { tenantId, workspaceId, userSubject: "member", role: "member", status: "active" }),
    );
    const response = await POST(request(validBody()), { params: Promise.resolve({ workspaceId, runtimeId }) });
    expect(response.status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("rejects unsupported or duplicate capabilities before authentication", async () => {
    const response = await POST(request({
      capabilities: ["message.send", "shell.execute"],
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }), { params: Promise.resolve({ workspaceId, runtimeId }) });
    expect(response.status).toBe(400);
    expect(mockAuthenticate).not.toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("rejects external OAuth clients", async () => {
    mockAuthenticate.mockResolvedValueOnce({ userSubject: "verified-owner", oauthClientId: "external-client" });
    const response = await POST(request(validBody()), { params: Promise.resolve({ workspaceId, runtimeId }) });
    expect(response.status).toBe(403);
    expect(mockWorkspaceTransaction).not.toHaveBeenCalled();
  });

  it("requires same-origin for cookie-authenticated grant mutations", async () => {
    const response = await POST(request(validBody(), false), { params: Promise.resolve({ workspaceId, runtimeId }) });
    expect(response.status).toBe(403);
    expect(mockAuthenticate).not.toHaveBeenCalled();
  });
});
