import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockAuthenticate, mockWorkspaceTransaction, mockQuery } = vi.hoisted(() => ({
  mockAuthenticate: vi.fn(), mockWorkspaceTransaction: vi.fn(), mockQuery: vi.fn(),
}));

vi.mock("../../../../../../../../../src/auth/neon-managed-auth.js", () => ({ authenticateNeonUser: mockAuthenticate }));
vi.mock("../../../../../../../../../src/db/workspace-transaction.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../../../../../../src/db/workspace-transaction.js")>();
  return { ...actual, withAuthenticatedWorkspaceTransaction: mockWorkspaceTransaction };
});

import { POST } from "./route.js";

const tenantId = "14000000-0000-4000-8000-000000000041";
const workspaceId = "24000000-0000-4000-8000-000000000041";
const runtimeId = "44000000-0000-4000-8000-000000000041";
const keyId = "axiom-key-1";

function request(body: unknown): Request {
  return new Request(`https://engineering-director.test/api/workspaces/${workspaceId}/axiom-runtimes/${runtimeId}/keys/${keyId}/retire`, {
    method: "POST",
    headers: { authorization: "Bearer test-token", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("Axiom runtime key retirement route", () => {
  beforeEach(() => {
    mockAuthenticate.mockReset().mockResolvedValue({ userSubject: "verified-owner" });
    mockQuery.mockReset().mockResolvedValue({ rows: [{ runtimeId, keyId, status: "retired" }] });
    mockWorkspaceTransaction.mockReset().mockImplementation(async (_scope, work) =>
      work({ query: mockQuery }, { tenantId, workspaceId, userSubject: "verified-owner", role: "owner", status: "active" }),
    );
  });

  it("retires only the explicitly confirmed key", async () => {
    const response = await POST(request({ confirm: "retire" }), {
      params: Promise.resolve({ workspaceId, runtimeId, keyId }),
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ retired: true, key: { runtimeId, keyId, status: "retired" } });
    expect(String(mockQuery.mock.calls[0]?.[0])).toContain("operator_retire_runtime_key");
    expect(mockQuery.mock.calls[0]?.[1]).toEqual([tenantId, workspaceId, runtimeId, keyId]);
  });

  it("requires exact confirmation and rejects unknown fields", async () => {
    const response = await POST(request({ confirm: "retire", force: true }), {
      params: Promise.resolve({ workspaceId, runtimeId, keyId }),
    });
    expect(response.status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("denies members before retiring a key", async () => {
    mockWorkspaceTransaction.mockImplementationOnce(async (_scope, work) =>
      work({ query: mockQuery }, { tenantId, workspaceId, userSubject: "member", role: "member", status: "active" }),
    );
    const response = await POST(request({ confirm: "retire" }), {
      params: Promise.resolve({ workspaceId, runtimeId, keyId }),
    });
    expect(response.status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });
});
