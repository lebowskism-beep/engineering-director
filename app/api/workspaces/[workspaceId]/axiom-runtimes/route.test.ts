import { generateKeyPairSync, randomUUID } from "node:crypto";
import { axiomRuntimePublicKeyFingerprint } from "../../../../../src/axiom/runtime-pairing.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockAuthenticate, mockWorkspaceTransaction, mockQuery } = vi.hoisted(() => ({
  mockAuthenticate: vi.fn(),
  mockWorkspaceTransaction: vi.fn(),
  mockQuery: vi.fn(),
}));

vi.mock("../../../../../src/auth/neon-managed-auth.js", () => ({
  authenticateNeonUser: mockAuthenticate,
}));
vi.mock("../../../../../src/db/workspace-transaction.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../../src/db/workspace-transaction.js")>();
  return {
    ...actual,
    withAuthenticatedWorkspaceTransaction: mockWorkspaceTransaction,
  };
});

import { GET, POST } from "./route.js";

const tenantId = "14000000-0000-4000-8000-000000000041";
const workspaceId = "24000000-0000-4000-8000-000000000041";
const idempotencyKey = "34000000-0000-4000-8000-000000000041";
const runtimeId = "44000000-0000-4000-8000-000000000041";
const challengeId = "54000000-0000-4000-8000-000000000041";
const publicKeyPem = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();
const fingerprintSha256 = axiomRuntimePublicKeyFingerprint(publicKeyPem);

function request(body: unknown, options: { bearer?: boolean; origin?: string } = {}): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (options.bearer !== false) headers.set("authorization", "Bearer test-token");
  if (options.origin) headers.set("origin", options.origin);
  return new Request(`https://engineering-director.test/api/workspaces/${workspaceId}/axiom-runtimes`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function validBody(overrides: Record<string, unknown> = {}) {
  return {
    idempotencyKey,
    displayLabel: "Development Axiom",
    runtimeVersion: "0.1.0",
    environment: "wsl2",
    instanceId: "operator-host",
    keyId: "axiom-key-1",
    publicKeyPem,
    ...overrides,
  };
}

function listRequest(): Request {
  return new Request(`https://engineering-director.test/api/workspaces/${workspaceId}/axiom-runtimes`, {
    method: "GET",
    headers: { authorization: "Bearer test-token" },
  });
}

function cookieListRequest(): Request {
  return new Request(`https://engineering-director.test/api/workspaces/${workspaceId}/axiom-runtimes`, {
    method: "GET",
    headers: { cookie: "neon-auth-session=test" },
  });
}

describe("Axiom operator runtime registration route", () => {
  beforeEach(() => {
    mockAuthenticate.mockReset().mockResolvedValue({ userSubject: "verified-owner" });
    mockQuery.mockReset().mockResolvedValue({
      rows: [{
        runtimeId, challengeId, tenantId, workspaceId,
        approvedBySubject: "verified-owner",
        challengeBytes: Buffer.from("challenge-bytes-32-characters!!".padEnd(32, "!")).subarray(0, 32),
        expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        keyId: "axiom-key-1",
        publicKeyPem,
        fingerprintSha256,
        runtimeStatus: "pending",
        keyStatus: "pending",
        challengeStatus: "pending",
        replayed: false,
      }],
    });
    mockWorkspaceTransaction.mockReset().mockImplementation(async (_scope, work) =>
      work({ query: mockQuery }, { tenantId, workspaceId, userSubject: "verified-owner", role: "owner", status: "active" }),
    );
  });

  it("allows same-origin cookie-authenticated status reads when browsers omit Origin", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const response = await GET(cookieListRequest(), { params: Promise.resolve({ workspaceId }) });
    expect(response.status).toBe(200);
    expect(mockAuthenticate).toHaveBeenCalledTimes(1);
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  it("lists pending runtimes even before a workspace grant exists", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{
      runtimeId,
      displayLabel: "Development Axiom",
      runtimeVersion: "0.1.0",
      environment: "wsl2",
      instanceId: "operator-host",
      runtimeStatus: "pending",
      lastSeenAt: null,
      keyId: "axiom-key-1",
      fingerprintSha256,
      keyStatus: "pending",
      challengeId,
      approvedBySubject: "verified-owner",
      challengeStatus: "pending",
      challengeExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      grantId: null,
      capabilities: null,
      grantStatus: null,
      grantExpiresAt: null,
    }] });
    const response = await GET(listRequest(), { params: Promise.resolve({ workspaceId }) });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      runtimes: [{
        runtimeId,
        runtimeStatus: "pending",
        keyStatus: "pending",
        challengeStatus: "pending",
        grantId: null,
        grantStatus: null,
      }],
    });
    expect(String(mockQuery.mock.calls[0]?.[0])).toContain("operator_list_workspace_runtime_status");
  });

  it("registers a pending runtime and returns only its public pairing challenge", async () => {
    const response = await POST(request(validBody()), { params: Promise.resolve({ workspaceId }) });
    expect(response.status).toBe(201);
    const payload = await response.json();
    expect(payload).toMatchObject({
      registered: true,
      runtime: { runtimeId, status: "pending" },
      pairingChallenge: {
        challengeId, runtimeId, tenantId, workspaceId, approvedBySubject: "verified-owner",
        keyId: "axiom-key-1", expiresAt: expect.any(String),
      },
      replayed: false,
    });
    expect(typeof payload.pairingChallenge.challenge).toBe("string");
    expect(mockWorkspaceTransaction).toHaveBeenCalledWith(
      { userSubject: "verified-owner", tenantId: null, workspaceId },
      expect.any(Function),
    );
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(String(mockQuery.mock.calls[0]?.[0])).toContain("operator_create_pairing_challenge_idempotent");
    const params = mockQuery.mock.calls[0]?.[1] as unknown[];
    expect(params.slice(0, 7)).toEqual([
      tenantId, workspaceId, idempotencyKey, "axiom-key-1",
      "Development Axiom", publicKeyPem, fingerprintSha256,
    ]);
    expect(params[7]).toBeInstanceOf(Uint8Array);
    expect((params[7] as Uint8Array).byteLength).toBe(32);
    expect(JSON.stringify(payload)).not.toContain("privateKey");
  });

  it("allows an active workspace admin", async () => {
    mockWorkspaceTransaction.mockImplementationOnce(async (_scope, work) =>
      work({ query: mockQuery }, { tenantId, workspaceId, userSubject: "verified-admin", role: "admin", status: "active" }),
    );
    mockQuery.mockResolvedValueOnce({ rows: [{
      runtimeId, challengeId, tenantId, workspaceId,
      approvedBySubject: "verified-admin",
      challengeBytes: Buffer.alloc(32, 7),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      keyId: "axiom-key-1",
      publicKeyPem,
      fingerprintSha256,
      runtimeStatus: "pending",
      keyStatus: "pending",
      challengeStatus: "pending",
      replayed: false,
    }] });
    const response = await POST(request(validBody()), { params: Promise.resolve({ workspaceId }) });
    expect(response.status).toBe(201);
  });

  it("denies a member before any Axiom mutation", async () => {
    mockWorkspaceTransaction.mockImplementationOnce(async (_scope, work) =>
      work({ query: mockQuery }, { tenantId, workspaceId, userSubject: "member", role: "member", status: "active" }),
    );
    const response = await POST(request(validBody()), { params: Promise.resolve({ workspaceId }) });
    expect(response.status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("rejects external OAuth clients", async () => {
    mockAuthenticate.mockResolvedValueOnce({ userSubject: "verified-owner", oauthClientId: "external-client" });
    const response = await POST(request(validBody()), { params: Promise.resolve({ workspaceId }) });
    expect(response.status).toBe(403);
    expect(mockWorkspaceTransaction).not.toHaveBeenCalled();
  });

  it("requires same-origin for cookie-authenticated mutations", async () => {
    const response = await POST(request(validBody(), { bearer: false }), { params: Promise.resolve({ workspaceId }) });
    expect(response.status).toBe(403);
    expect(mockAuthenticate).not.toHaveBeenCalled();
  });

  it("accepts same-origin cookie-authenticated mutations", async () => {
    const response = await POST(request(validBody(), { bearer: false, origin: "https://engineering-director.test" }), {
      params: Promise.resolve({ workspaceId }),
    });
    expect(response.status).toBe(201);
  });

  it("rejects unknown fields and malformed identifiers before authentication", async () => {
    const response = await POST(request(validBody({ tenantId: randomUUID() })), { params: Promise.resolve({ workspaceId }) });
    expect(response.status).toBe(400);
    expect(mockAuthenticate).not.toHaveBeenCalled();
    expect(mockWorkspaceTransaction).not.toHaveBeenCalled();
  });

  it("returns the same challenge on an idempotent replay", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{
      runtimeId, challengeId, tenantId, workspaceId,
      approvedBySubject: "verified-owner",
      challengeBytes: Buffer.alloc(32, 3),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      keyId: "axiom-key-1",
      publicKeyPem,
      fingerprintSha256,
      runtimeStatus: "active",
      keyStatus: "active",
      challengeStatus: "consumed",
      replayed: true,
    }] });
    const response = await POST(request(validBody()), { params: Promise.resolve({ workspaceId }) });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      replayed: true,
      runtime: { runtimeId, status: "active", keyStatus: "active", fingerprintSha256 },
      pairingChallenge: { status: "consumed" },
    });
  });

  it("rejects non-Ed25519 public keys before database mutation", async () => {
    const rsaPublicKeyPem = generateKeyPairSync("rsa", { modulusLength: 2048 })
      .publicKey.export({ type: "spki", format: "pem" }).toString();
    const response = await POST(request(validBody({ publicKeyPem: rsaPublicKeyPem })), {
      params: Promise.resolve({ workspaceId }),
    });
    expect(response.status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("maps a database authorization denial to forbidden", async () => {
    mockWorkspaceTransaction.mockRejectedValueOnce(Object.assign(new Error("not authorized"), { code: "42501" }));
    const response = await POST(request(validBody()), { params: Promise.resolve({ workspaceId }) });
    expect(response.status).toBe(403);
  });
});
