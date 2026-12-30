import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockAuthenticate, mockWorkspaceTransaction, mockQuery } = vi.hoisted(() => ({
  mockAuthenticate: vi.fn(),
  mockWorkspaceTransaction: vi.fn(),
  mockQuery: vi.fn(),
}));

vi.mock("../../../../../../../../src/auth/neon-managed-auth.js", () => ({
  authenticateNeonUser: mockAuthenticate,
}));
vi.mock("../../../../../../../../src/db/workspace-transaction.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../../../../../src/db/workspace-transaction.js")>();
  return { ...actual, withAuthenticatedWorkspaceTransaction: mockWorkspaceTransaction };
});

import { DELETE } from "./route.js";

const tenantId = "14000000-0000-4000-8000-000000000041";
const workspaceId = "24000000-0000-4000-8000-000000000041";
const runtimeId = "44000000-0000-4000-8000-000000000041";
const grantId = "64000000-0000-4000-8000-000000000041";

function request(): Request {
  return new Request(`https://engineering-director.test/api/workspaces/${workspaceId}/axiom-runtimes/${runtimeId}/grants/${grantId}`, {
    method: "DELETE",
    headers: { authorization: "Bearer test-token" },
  });
}

describe("Axiom workspace grant revocation route", () => {
  beforeEach(() => {
    mockAuthenticate.mockReset().mockResolvedValue({ userSubject: "verified-owner" });
    mockQuery.mockReset().mockResolvedValue({
      rows: [{ grantId, runtimeId, status: "revoked", revokedAt: new Date().toISOString() }],
    });
    mockWorkspaceTransaction.mockReset().mockImplementation(async (_scope, work) =>
      work({ query: mockQuery }, { tenantId, workspaceId, userSubject: "verified-owner", role: "owner", status: "active" }),
    );
  });

  it("revokes only the exact workspace grant", async () => {
    const response = await DELETE(request(), { params: Promise.resolve({ workspaceId, runtimeId, grantId }) });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      revoked: true,
      grant: { grantId, runtimeId },
    });
    expect(String(mockQuery.mock.calls[0]?.[0])).toContain("operator_revoke_workspace_grant");
    expect(mockQuery.mock.calls[0]?.[1]).toEqual([tenantId, workspaceId, grantId]);
  });

  it("denies members before calling the revocation function", async () => {
    mockWorkspaceTransaction.mockImplementationOnce(async (_scope, work) =>
      work({ query: mockQuery }, { tenantId, workspaceId, userSubject: "member", role: "member", status: "active" }),
    );
    const response = await DELETE(request(), { params: Promise.resolve({ workspaceId, runtimeId, grantId }) });
    expect(response.status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("rejects external OAuth clients", async () => {
    mockAuthenticate.mockResolvedValueOnce({ userSubject: "verified-owner", oauthClientId: "external-client" });
    const response = await DELETE(request(), { params: Promise.resolve({ workspaceId, runtimeId, grantId }) });
    expect(response.status).toBe(403);
    expect(mockWorkspaceTransaction).not.toHaveBeenCalled();
  });
});
