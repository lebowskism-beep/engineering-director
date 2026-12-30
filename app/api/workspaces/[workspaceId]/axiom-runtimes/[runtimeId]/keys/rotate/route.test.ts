import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { axiomRuntimePublicKeyFingerprint } from "../../../../../../../../src/axiom/runtime-pairing.js";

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

import { POST } from "./route.js";

const tenantId = "14000000-0000-4000-8000-000000000041";
const workspaceId = "24000000-0000-4000-8000-000000000041";
const runtimeId = "44000000-0000-4000-8000-000000000041";
const challengeId = "54000000-0000-4000-8000-000000000041";
const keyPair = generateKeyPairSync("ed25519");
const publicKeyPem = keyPair.publicKey.export({ type: "spki", format: "pem" }).toString();
const fingerprintSha256 = axiomRuntimePublicKeyFingerprint(publicKeyPem);

function request(body: unknown, bearer = true): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (bearer) headers.set("authorization", "Bearer test-token");
  return new Request(
    `https://engineering-director.test/api/workspaces/${workspaceId}/axiom-runtimes/${runtimeId}/keys/rotate`,
    { method: "POST", headers, body: JSON.stringify(body) },
  );
}

describe("Axiom runtime key rotation route", () => {
  beforeEach(() => {
    mockAuthenticate.mockReset().mockResolvedValue({ userSubject: "verified-owner" });
    mockQuery.mockReset().mockResolvedValue({ rows: [{
      challengeId, runtimeId, tenantId, workspaceId,
      approvedBySubject: "verified-owner",
      keyId: "axiom-key-2",
      challengeBytes: Buffer.alloc(32, 0x42),
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      publicKeyPem,
      fingerprintSha256,
      replayed: false,
    }] });
    mockWorkspaceTransaction.mockReset().mockImplementation(async (_scope, work) =>
      work({ query: mockQuery }, { tenantId, workspaceId, userSubject: "verified-owner", role: "owner", status: "active" }),
    );
  });

  it("creates a bounded challenge for a canonical Ed25519 public key", async () => {
    const response = await POST(request({ keyId: "axiom-key-2", publicKeyPem }), {
      params: Promise.resolve({ workspaceId, runtimeId }),
    });
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      rotationChallenge: {
        challengeId, runtimeId, tenantId, workspaceId,
        approvedBySubject: "verified-owner",
        keyId: "axiom-key-2",
        challenge: Buffer.alloc(32, 0x42).toString("base64url"),
        fingerprintSha256,
        replayed: false,
      },
    });
    expect(String(mockQuery.mock.calls[0]?.[0])).toContain("operator_create_key_rotation_challenge");
    expect(mockQuery.mock.calls[0]?.[1]).toEqual([
      tenantId, workspaceId, runtimeId, "axiom-key-2", publicKeyPem, fingerprintSha256, expect.any(Uint8Array),
    ]);
    expect((mockQuery.mock.calls[0]?.[1] as unknown[])[6]).toHaveLength(32);
  });

  it("rejects non-Ed25519 keys before database mutation", async () => {
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey
      .export({ type: "spki", format: "pem" }).toString();
    const response = await POST(request({ keyId: "axiom-key-2", publicKeyPem: rsa }), {
      params: Promise.resolve({ workspaceId, runtimeId }),
    });
    expect(response.status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("denies members before creating a challenge", async () => {
    mockWorkspaceTransaction.mockImplementationOnce(async (_scope, work) =>
      work({ query: mockQuery }, { tenantId, workspaceId, userSubject: "member", role: "member", status: "active" }),
    );
    const response = await POST(request({ keyId: "axiom-key-2", publicKeyPem }), {
      params: Promise.resolve({ workspaceId, runtimeId }),
    });
    expect(response.status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("rejects external OAuth clients", async () => {
    mockAuthenticate.mockResolvedValueOnce({ userSubject: "verified-owner", oauthClientId: "external-client" });
    const response = await POST(request({ keyId: "axiom-key-2", publicKeyPem }), {
      params: Promise.resolve({ workspaceId, runtimeId }),
    });
    expect(response.status).toBe(403);
    expect(mockWorkspaceTransaction).not.toHaveBeenCalled();
  });

  it("requires explicit JSON and a same-origin or bearer-authenticated request", async () => {
    const response = await POST(request({ keyId: "axiom-key-2", publicKeyPem }, false), {
      params: Promise.resolve({ workspaceId, runtimeId }),
    });
    expect(response.status).toBe(403);
    expect(mockAuthenticate).not.toHaveBeenCalled();
  });
});
