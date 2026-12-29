import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  withAuthenticatedTenantTransaction: vi.fn(),
  setDatabaseTransactionIdentityContext: vi.fn(),
  membership: {
    tenantId: "10000000-0000-4000-8000-000000000001",
    userSubject: "neon-user-subject-123",
    role: "owner" as "owner" | "admin" | "member" | "viewer",
  },
  query: vi.fn(),
}));

vi.mock("../../../../../src/auth/neon-managed-auth", () => ({
  authenticateNeonUser: mocks.authenticateNeonUser,
}));
vi.mock("../../../../../src/db/tenant-transaction", () => ({
  withAuthenticatedTenantTransaction: mocks.withAuthenticatedTenantTransaction,
}));
vi.mock("../../../../../src/db/transaction", () => ({
  setDatabaseTransactionIdentityContext: mocks.setDatabaseTransactionIdentityContext,
}));
vi.mock("../../../../../src/web/tenant-context", () => ({
  TenantSelectionError: class TenantSelectionError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
}));

import { GET, POST } from "./route";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const userSubject = "neon-user-subject-123";
const origin = "https://engineering-director.example";
const endpoint = `${origin}/api/workspaces/${workspaceId}/workers`;
const params = { params: Promise.resolve({ workspaceId }) };

function makeRequest(method: "GET" | "POST", options: {
  body?: string;
  headers?: Record<string, string>;
  url?: string;
} = {}) {
  const headers = new Headers(options.headers);
  if (!headers.has("origin") && !headers.has("authorization")) headers.set("origin", origin);
  return new Request(options.url ?? endpoint, {
    method,
    headers,
    ...(options.body !== undefined ? { body: options.body } : {}),
  });
}

function publicKeyPem(): string {
  return generateKeyPairSync("ed25519").publicKey
    .export({ type: "spki", format: "pem" }).toString();
}

describe("workspace paired-worker registry API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.membership = { tenantId, userSubject, role: "owner" };
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject });
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes("SELECT id FROM app.workspaces")) {
        return { rows: [{ id: workspaceId }], rowCount: 1 };
      }
      if (sql.includes("FROM app.local_workers")) {
        return {
          rows: [{
            workerId: "30000000-0000-4000-8000-000000000003",
            label: "Desktop worker",
            keyId: "key-id",
            capabilities: ["node_builtin_tests"],
            status: "active",
            pairedAt: "2026-12-29T00:00:00.000Z",
            lastSeenAt: null,
            revokedAt: null,
          }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 1 };
    });
    mocks.withAuthenticatedTenantTransaction.mockImplementation(
      async (_scope: unknown, work: (client: unknown, membership: unknown) => Promise<unknown>) =>
        work({ query: mocks.query }, mocks.membership),
    );
  });

  it("lists workspace workers without exposing public keys", async () => {
    const response = await GET(makeRequest("GET"), params);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = await response.json();
    expect(body.workers).toHaveLength(1);
    expect(JSON.stringify(body)).not.toContain("publicKeyPem");
    expect(mocks.setDatabaseTransactionIdentityContext).toHaveBeenCalledWith(
      expect.anything(),
      { kind: "tenant", userSubject, tenantId, workspaceId },
    );
  });

  it("registers only a validated Ed25519 public key for an owner", async () => {
    const pem = publicKeyPem();
    const response = await POST(makeRequest("POST", {
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ label: "Desktop worker", publicKeyPem: pem }),
    }), params);
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.worker).toMatchObject({
      label: "Desktop worker",
      capabilities: ["node_builtin_tests"],
      status: "active",
    });
    expect(body.worker.keyId).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    const insert = mocks.query.mock.calls.find(([sql]) =>
      String(sql).includes("INSERT INTO app.local_workers"),
    );
    expect(insert).toBeDefined();
    expect(insert?.[1]).toEqual([
      body.worker.workerId,
      tenantId,
      workspaceId,
      userSubject,
      "Desktop worker",
      body.worker.keyId,
      pem,
    ]);
  });

  it("rejects registration by a non-admin member", async () => {
    mocks.membership = { tenantId, userSubject, role: "member" };
    const response = await POST(makeRequest("POST", {
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ label: "Desktop worker", publicKeyPem: publicKeyPem() }),
    }), params);
    expect(response.status).toBe(403);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("rejects an RSA key even when its PEM is otherwise valid", async () => {
    const pem = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey
      .export({ type: "spki", format: "pem" }).toString();
    const response = await POST(makeRequest("POST", {
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ label: "Desktop worker", publicKeyPem: pem }),
    }), params);
    expect(response.status).toBe(400);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("rejects cross-origin cookie requests before authentication", async () => {
    const response = await POST(makeRequest("POST", {
      headers: { origin: "https://attacker.example", "content-type": "application/json" },
      body: JSON.stringify({ label: "Desktop worker", publicKeyPem: publicKeyPem() }),
    }), params);
    expect(response.status).toBe(403);
    expect(mocks.authenticateNeonUser).not.toHaveBeenCalled();
  });

  it("rejects malformed workspace identifiers before database access", async () => {
    const response = await POST(makeRequest("POST", {
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ label: "Desktop worker", publicKeyPem: publicKeyPem() }),
    }), { params: Promise.resolve({ workspaceId: "not-a-uuid" }) });
    expect(response.status).toBe(400);
    expect(mocks.withAuthenticatedTenantTransaction).not.toHaveBeenCalled();
  });
});
