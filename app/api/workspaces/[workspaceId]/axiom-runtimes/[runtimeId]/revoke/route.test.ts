import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockAuthenticate, mockWorkspaceTransaction, mockQuery } = vi.hoisted(() => ({
  mockAuthenticate: vi.fn(), mockWorkspaceTransaction: vi.fn(), mockQuery: vi.fn(),
}));

vi.mock("../../../../../../../src/auth/neon-managed-auth.js", () => ({ authenticateNeonUser: mockAuthenticate }));
vi.mock("../../../../../../../src/db/workspace-transaction.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../../../../src/db/workspace-transaction.js")>();
  return { ...actual, withAuthenticatedWorkspaceTransaction: mockWorkspaceTransaction };
});

import { POST } from "./route.js";

const tenantId = "14000000-0000-4000-8000-000000000041";
const workspaceId = "24000000-0000-4000-8000-000000000041";
const runtimeId = "44000000-0000-4000-8000-000000000041";

function request(body: unknown): Request {
  return new Request(`https://engineering-director.test/api/workspaces/${workspaceId}/axiom-runtimes/${runtimeId}/revoke`, {
    method: "POST",
    headers: { authorization: "Bearer test-token", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("Axiom runtime revocation route", () => {
  beforeEach(() => {
    mockAuthenticate.mockReset().mockResolvedValue({ userSubject: "verified-owner" });
    mockQuery.mockReset().mockResolvedValue({ rows: [{ runtimeId, status: "revoked" }] });
    mockWorkspaceTransaction.mockReset().mockImplementation(async (_scope, work) =>
      work({ query: mockQuery }, { tenantId, workspaceId, userSubject: "verified-owner", role: "owner", status: "active" }),
    );
  });

  it("irreversibly revokes the exact runtime after explicit confirmation", async () => {
    const response = await POST(request({ confirm: "revoke" }), {
      params: Promise.resolve({ workspaceId, runtimeId }),
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ revoked: true, runtime: { runtimeId, status: "revoked" } });
    expect(String(mockQuery.mock.calls[0]?.[0])).toContain("operator_revoke_runtime");
    expect(mockQuery.mock.calls[0]?.[1]).toEqual([tenantId, workspaceId, runtimeId]);
  });

  it("does not mutate without exact confirmation", async () => {
    const response = await POST(request({ confirm: "yes" }), {
      params: Promise.resolve({ workspaceId, runtimeId }),
    });
    expect(response.status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("denies members before revocation", async () => {
    mockWorkspaceTransaction.mockImplementationOnce(async (_scope, work) =>
      work({ query: mockQuery }, { tenantId, workspaceId, userSubject: "member", role: "member", status: "active" }),
    );
    const response = await POST(request({ confirm: "revoke" }), {
      params: Promise.resolve({ workspaceId, runtimeId }),
    });
    expect(response.status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });
});
