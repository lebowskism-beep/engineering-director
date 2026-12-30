import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  axiomRuntimePublicKeyFingerprint,
  signAxiomRuntimePairingChallenge,
  type AxiomRuntimePairingChallenge,
} from "../../../../../../../src/axiom/runtime-pairing.js";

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
const challengeId = "54000000-0000-4000-8000-000000000041";
const keyPair = generateKeyPairSync("ed25519");
const publicKeyPem = keyPair.publicKey.export({ type: "spki", format: "pem" }).toString();
const fingerprintSha256 = axiomRuntimePublicKeyFingerprint(publicKeyPem);

function request(body: unknown, options: { bearer?: boolean; origin?: string } = {}): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (options.bearer !== false) headers.set("authorization", "Bearer test-token");
  if (options.origin) headers.set("origin", options.origin);
  return new Request(`https://engineering-director.test/api/workspaces/${workspaceId}/axiom-runtimes/${runtimeId}/pair`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function signedChallenge(): { challenge: AxiomRuntimePairingChallenge; signature: string; bytes: Buffer } {
  const bytes = Buffer.alloc(32, 0x42);
  const challenge: AxiomRuntimePairingChallenge = {
    challengeId, runtimeId, tenantId, workspaceId,
    approvedBySubject: "verified-owner",
    keyId: "axiom-key-1",
    challenge: bytes.toString("base64url"),
    expiresAt: Date.now() + 120_000,
  };
  return {
    challenge,
    signature: signAxiomRuntimePairingChallenge(challenge, keyPair.privateKey),
    bytes,
  };
}

describe("Axiom runtime pairing proof route", () => {
  beforeEach(() => {
    mockAuthenticate.mockReset().mockResolvedValue({ userSubject: "verified-owner" });
    mockQuery.mockReset();
    mockWorkspaceTransaction.mockReset().mockImplementation(async (_scope, work) =>
      work({ query: mockQuery }, { tenantId, workspaceId, userSubject: "verified-owner", role: "owner", status: "active" }),
    );
  });

  it("verifies the exact Ed25519 challenge and atomically activates the runtime", async () => {
    const signed = signedChallenge();
    mockQuery
      .mockResolvedValueOnce({ rows: [{
        challengeId, runtimeId, tenantId, workspaceId,
        approvedBySubject: "verified-owner",
        keyId: "axiom-key-1",
        challengeBytes: signed.bytes,
        expiresAt: signed.challenge.expiresAt,
        publicKeyPem,
        fingerprintSha256,
      }] })
      .mockResolvedValueOnce({ rows: [{
        runtimeId,
        displayLabel: "Development Axiom",
        keyId: "axiom-key-1",
        fingerprintSha256,
        status: "active",
      }] });

    const response = await POST(request({ challengeId, signature: signed.signature }), {
      params: Promise.resolve({ workspaceId, runtimeId }),
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      paired: true,
      runtime: { runtimeId, status: "active", keyId: "axiom-key-1", fingerprintSha256 },
    });
    expect(mockQuery).toHaveBeenCalledTimes(2);
    expect(String(mockQuery.mock.calls[0]?.[0])).toContain("operator_get_pairing_challenge");
    expect(String(mockQuery.mock.calls[1]?.[0])).toContain("operator_complete_pairing_challenge");
  });

  it("does not consume the challenge when proof was signed by a different key", async () => {
    const signed = signedChallenge();
    const wrongKey = generateKeyPairSync("ed25519");
    const wrongSignature = signAxiomRuntimePairingChallenge(signed.challenge, wrongKey.privateKey);
    mockQuery.mockResolvedValueOnce({ rows: [{
      challengeId, runtimeId, tenantId, workspaceId,
      approvedBySubject: "verified-owner",
      keyId: "axiom-key-1",
      challengeBytes: signed.bytes,
      expiresAt: signed.challenge.expiresAt,
      publicKeyPem,
      fingerprintSha256,
    }] });

    const response = await POST(request({ challengeId, signature: wrongSignature }), {
      params: Promise.resolve({ workspaceId, runtimeId }),
    });
    expect(response.status).toBe(400);
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  it("denies members before reading or consuming a challenge", async () => {
    mockWorkspaceTransaction.mockImplementationOnce(async (_scope, work) =>
      work({ query: mockQuery }, { tenantId, workspaceId, userSubject: "member", role: "member", status: "active" }),
    );
    const response = await POST(request({ challengeId, signature: "A".repeat(86) }), {
      params: Promise.resolve({ workspaceId, runtimeId }),
    });
    expect(response.status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("rejects external OAuth clients", async () => {
    mockAuthenticate.mockResolvedValueOnce({ userSubject: "verified-owner", oauthClientId: "external-client" });
    const response = await POST(request({ challengeId, signature: "A".repeat(86) }), {
      params: Promise.resolve({ workspaceId, runtimeId }),
    });
    expect(response.status).toBe(403);
    expect(mockWorkspaceTransaction).not.toHaveBeenCalled();
  });

  it("rejects malformed proof bodies before authentication", async () => {
    const response = await POST(request({ challengeId, signature: "bad", extra: true }), {
      params: Promise.resolve({ workspaceId, runtimeId }),
    });
    expect(response.status).toBe(400);
    expect(mockAuthenticate).not.toHaveBeenCalled();
    expect(mockWorkspaceTransaction).not.toHaveBeenCalled();
  });
});
