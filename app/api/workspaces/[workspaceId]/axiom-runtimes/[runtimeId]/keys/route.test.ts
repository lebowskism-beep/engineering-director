import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockAuthenticate, mockWorkspaceTransaction, mockQuery } = vi.hoisted(() => ({
  mockAuthenticate: vi.fn(),
  mockWorkspaceTransaction: vi.fn(),
  mockQuery: vi.fn(),
}));

vi.mock("../../../../../../../src/auth/neon-managed-auth.js", () => ({ authenticateNeonUser: mockAuthenticate }));
vi.mock("../../../../../../../src/db/workspace-transaction.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../../../../src/db/workspace-transaction.js")>();
  return { ...actual, withAuthenticatedWorkspaceTransaction: mockWorkspaceTransaction };
});

import { GET } from "./route.js";

const tenantId = "14000000-0000-4000-8000-000000000041";
const workspaceId = "24000000-0000-4000-8000-000000000041";
const runtimeId = "44000000-0000-4000-8000-000000000041";

function request(): Request {
  return new Request(`https://engineering-director.test/api/workspaces/${workspaceId}/axiom-runtimes/${runtimeId}/keys`, {
    headers: { authorization: "Bearer test-token" },
  });
}

function cookieRequest(): Request {
  return new Request(`https://engineering-director.test/api/workspaces/${workspaceId}/axiom-runtimes/${runtimeId}/keys`, {
    headers: { cookie: "neon-auth-session=test" },
  });
}

describe("Axiom runtime key status route", () => {
  beforeEach(() => {
    mockAuthenticate.mockReset().mockResolvedValue({ userSubject: "verified-owner" });
    mockQuery.mockReset().mockResolvedValue({ rows: [{
      keyId: "axiom-key-1",
      fingerprintSha256: "a".repeat(64),
      status: "active",
      createdAt: new Date().toISOString(),
      retiredAt: null,
      revokedAt: null,
    }] });
    mockWorkspaceTransaction.mockReset().mockImplementation(async (_scope, work) =>
      work({ query: mockQuery }, { tenantId, workspaceId, userSubject: "verified-owner", role: "owner", status: "active" }),
    );
  });

  it("allows cookie-authenticated key reads when browsers omit Origin", async () => {
    const response = await GET(cookieRequest(), { params: Promise.resolve({ workspaceId, runtimeId }) });
    expect(response.status).toBe(200);
    expect(mockAuthenticate).toHaveBeenCalledTimes(1);
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  it("returns only public key metadata for the exact runtime", async () => {
    const response = await GET(request(), { params: Promise.resolve({ workspaceId, runtimeId }) });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      keys: [{ keyId: "axiom-key-1", fingerprintSha256: "a".repeat(64), status: "active" }],
    });
    expect(String(mockQuery.mock.calls[0]?.[0])).toContain("operator_list_runtime_keys");
    expect(mockQuery.mock.calls[0]?.[1]).toEqual([tenantId, workspaceId, runtimeId]);
  });

  it("denies members before reading key metadata", async () => {
    mockWorkspaceTransaction.mockImplementationOnce(async (_scope, work) =>
      work({ query: mockQuery }, { tenantId, workspaceId, userSubject: "member", role: "member", status: "active" }),
    );
    const response = await GET(request(), { params: Promise.resolve({ workspaceId, runtimeId }) });
    expect(response.status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("rejects malformed key fingerprints returned by the database", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{
      keyId: "axiom-key-1", fingerprintSha256: "not-a-digest", status: "active",
      createdAt: new Date().toISOString(), revokedAt: null,
    }] });
    const response = await GET(request(), { params: Promise.resolve({ workspaceId, runtimeId }) });
    expect(response.status).toBe(503);
  });
});
