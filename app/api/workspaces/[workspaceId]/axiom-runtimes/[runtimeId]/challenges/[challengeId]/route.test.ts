import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockAuthenticate, mockWorkspaceTransaction, mockQuery } = vi.hoisted(() => ({
  mockAuthenticate: vi.fn(), mockWorkspaceTransaction: vi.fn(), mockQuery: vi.fn(),
}));

vi.mock("../../../../../../../../../src/axiom/operator-http.js", () => ({
  authenticateAxiomOperator: mockAuthenticate,
  operatorDatabaseError: (_error: unknown, fallback: string) => Response.json({ error: fallback }, { status: 503 }),
  operatorPrivateJson: (body: unknown, init: ResponseInit = {}) => Response.json(body, init),
  operatorSameOriginOrNativeBearer: () => true,
  operatorTenantError: () => null,
}));
vi.mock("../../../../../../../../../src/db/workspace-transaction.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../../../../../../src/db/workspace-transaction.js")>();
  return { ...actual, withAuthenticatedWorkspaceTransaction: mockWorkspaceTransaction };
});

import { GET } from "./route.js";

const tenantId = "14000000-0000-4000-8000-000000000041";
const workspaceId = "24000000-0000-4000-8000-000000000041";
const runtimeId = "44000000-0000-4000-8000-000000000041";
const challengeId = "54000000-0000-4000-8000-000000000041";

function request(): Request {
  return new Request(
    `https://engineering-director.test/api/workspaces/${workspaceId}/axiom-runtimes/${runtimeId}/challenges/${challengeId}`,
    { headers: { authorization: "Bearer test-token" } },
  );
}

describe("Axiom pending pairing challenge retrieval", () => {
  beforeEach(() => {
    mockAuthenticate.mockReset().mockResolvedValue({ identity: { userSubject: "verified-owner" } });
    mockQuery.mockReset().mockResolvedValue({ rows: [{
      challengeId, runtimeId, tenantId, workspaceId,
      approvedBySubject: "verified-owner",
      keyId: "axiom-key-1",
      challengeBytes: Buffer.alloc(32, 0x42),
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
      publicKeyPem: "ed25519-public-key-pem",
      fingerprintSha256: "a".repeat(64),
    }] });
    mockWorkspaceTransaction.mockReset().mockImplementation(async (_scope, work) =>
      work({ query: mockQuery }, { tenantId, workspaceId, userSubject: "verified-owner", role: "owner", status: "active" }),
    );
  });

  it("returns the exact pending challenge to its original verified operator", async () => {
    const response = await GET(request(), { params: Promise.resolve({ workspaceId, runtimeId, challengeId }) });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      pairingChallenge: {
        challengeId, runtimeId, tenantId, workspaceId,
        approvedBySubject: "verified-owner",
        keyId: "axiom-key-1",
        challenge: Buffer.alloc(32, 0x42).toString("base64url"),
        fingerprintSha256: "a".repeat(64),
        status: "pending",
      },
    });
    expect(String(mockQuery.mock.calls[0]?.[0])).toContain("operator_get_pairing_challenge");
    expect(mockQuery.mock.calls[0]?.[1]).toEqual([tenantId, workspaceId, challengeId]);
  });

  it("denies workspace members before retrieving challenge bytes", async () => {
    mockWorkspaceTransaction.mockImplementationOnce(async (_scope, work) =>
      work({ query: mockQuery }, { tenantId, workspaceId, userSubject: "member", role: "member", status: "active" }),
    );
    const response = await GET(request(), { params: Promise.resolve({ workspaceId, runtimeId, challengeId }) });
    expect(response.status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("rejects a challenge for a different runtime", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{
      challengeId, runtimeId: "44000000-0000-4000-8000-000000000042", tenantId, workspaceId,
      approvedBySubject: "verified-owner", keyId: "axiom-key-1",
      challengeBytes: Buffer.alloc(32, 0x42),
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
      publicKeyPem: "ed25519-public-key-pem", fingerprintSha256: "a".repeat(64),
    }] });
    const response = await GET(request(), { params: Promise.resolve({ workspaceId, runtimeId, challengeId }) });
    expect(response.status).toBe(503);
  });
});
