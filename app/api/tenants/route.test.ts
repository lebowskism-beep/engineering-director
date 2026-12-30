import { beforeEach, describe, expect, it, vi } from "vitest";

type MockDatabaseClient = {
  query: (...args: unknown[]) => Promise<{ rows: unknown[]; rowCount: number }>;
  release: () => void;
};

const mocks = vi.hoisted(() => {
  const client = {
    query: vi.fn(async (..._args: unknown[]) => ({
      rows: [{
        tenantId: "10000000-0000-4000-8000-000000000001",
        name: "Engineering Team",
        role: "owner",
      }],
      rowCount: 1,
    })),
    release: vi.fn(),
  };
  return {
    client,
    authenticateNeonUser: vi.fn(),
    createTenantForUser: vi.fn(),
    withDatabaseTransactionContext: vi.fn(async (_context: unknown, work: (dbClient: MockDatabaseClient) => Promise<unknown>) => work(client)),
  };
});

vi.mock("../../../src/auth/neon-managed-auth", () => ({
  authenticateNeonUser: mocks.authenticateNeonUser,
}));
vi.mock("../../../src/db/tenant-provisioning", () => ({
  createTenantForUser: mocks.createTenantForUser,
  TenantProvisioningError: class TenantProvisioningError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
}));
vi.mock("../../../src/db/transaction", () => ({
  withDatabaseTransactionContext: mocks.withDatabaseTransactionContext,
}));

import { GET, POST } from "./route";

const userSubject = "neon-user-subject-123";
const tenantId = "10000000-0000-4000-8000-000000000001";
const origin = "https://engineering-director.example";
const endpoint = `${origin}/api/tenants`;

function request(
  method: "GET" | "POST",
  options: {
    body?: string;
    headers?: Record<string, string>;
    includeOrigin?: boolean;
  } = {},
): Request {
  const headers = new Headers(options.headers);
  if (options.includeOrigin !== false) headers.set("origin", origin);
  return new Request(endpoint, {
    method,
    headers,
    ...(options.body !== undefined ? { body: options.body } : {}),
  });
}

describe("tenant API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject });
    mocks.createTenantForUser.mockResolvedValue({
      tenantId,
      name: "Engineering Team",
      role: "owner",
      created: true,
    });
    mocks.client.query.mockResolvedValue({
      rows: [{ tenantId, name: "Engineering Team", role: "owner" }],
      rowCount: 1,
    });
    mocks.withDatabaseTransactionContext.mockImplementation(async (_context, work) => work(mocks.client));
  });

  it("rejects external OAuth clients from tenant listing and management", async () => {
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject, oauthClientId: "external-client" });
    const response = await GET(request("GET"));
    expect(response.status).toBe(403);
    expect(mocks.withDatabaseTransactionContext).not.toHaveBeenCalled();
  });

  it("lists only the authenticated user's active organizations", async () => {
    const response = await GET(request("GET"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      tenants: [{ tenantId, name: "Engineering Team", role: "owner" }],
    });
    expect(mocks.authenticateNeonUser).toHaveBeenCalledOnce();
    expect(mocks.withDatabaseTransactionContext).toHaveBeenCalledWith(
      { kind: "subject", userSubject },
      expect.any(Function),
    );
    expect(mocks.client.query).toHaveBeenCalledWith(
      expect.stringContaining("membership.user_subject = $1"),
      [userSubject],
    );
    const tenantListQuery = String(mocks.client.query.mock.calls[0]?.[0]);
    expect(tenantListQuery).not.toMatch(/\bFOR\s+(?:NO\s+KEY\s+)?UPDATE|\bFOR\s+SHARE\b/i);
    expect(mocks.createTenantForUser).not.toHaveBeenCalled();
  });

  it("rejects cross-origin organization creation before authentication or database access", async () => {
    const response = await POST(request("POST", {
      body: JSON.stringify({ name: "Engineering Team" }),
      headers: {
        origin: "https://attacker.example",
        authorization: "Bearer attacker-supplied-token",
        "content-type": "application/json",
        "idempotency-key": "request-123",
      },
      includeOrigin: false,
    }));
    expect(response.status).toBe(403);
    expect(mocks.authenticateNeonUser).not.toHaveBeenCalled();
    expect(mocks.withDatabaseTransactionContext).not.toHaveBeenCalled();
  });

  it("rejects an originless organization write without bearer authentication", async () => {
    const response = await POST(request("POST", { includeOrigin: false }));
    expect(response.status).toBe(403);
    expect(mocks.authenticateNeonUser).not.toHaveBeenCalled();
    expect(mocks.withDatabaseTransactionContext).not.toHaveBeenCalled();
  });

  it("allows a native first-tenant bootstrap with a bearer token and no browser Origin", async () => {
    mocks.client.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const response = await POST(request("POST", {
      headers: { authorization: "Bearer native-access-token" },
      includeOrigin: false,
    }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      tenants: [{ tenantId, name: "Engineering Team", role: "owner" }],
    });
    expect(mocks.authenticateNeonUser).toHaveBeenCalledOnce();
    expect(mocks.createTenantForUser).toHaveBeenCalledWith(mocks.client, {
      userSubject,
      requestKey: "first-personal-tenant-v1",
      name: "Personal workspace",
    });
  });

  it("creates an organization with the authenticated owner and stable idempotency key", async () => {
    const response = await POST(request("POST", {
      body: JSON.stringify({ name: "Engineering Team" }),
      headers: {
        "content-type": "application/json",
        "idempotency-key": "request-123",
      },
    }));
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      tenants: [{ tenantId, name: "Engineering Team", role: "owner" }],
      createdTenantId: tenantId,
    });
    expect(mocks.createTenantForUser).toHaveBeenCalledWith(mocks.client, {
      userSubject,
      requestKey: "request-123",
      name: "Engineering Team",
    });
  });

  it("requires an idempotency key for named organization creation", async () => {
    const response = await POST(request("POST", {
      body: JSON.stringify({ name: "Engineering Team" }),
      headers: { "content-type": "application/json" },
    }));
    expect(response.status).toBe(400);
    expect(mocks.createTenantForUser).not.toHaveBeenCalled();
  });

  it("bootstraps the first personal organization only when none exists", async () => {
    mocks.client.query
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({
        rows: [{ tenantId, name: "Personal workspace", role: "owner" }],
        rowCount: 1,
      });

    const response = await POST(request("POST"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      tenants: [{ tenantId, name: "Personal workspace", role: "owner" }],
    });
    expect(mocks.createTenantForUser).toHaveBeenCalledWith(mocks.client, {
      userSubject,
      requestKey: "first-personal-tenant-v1",
      name: "Personal workspace",
    });
  });

  it("returns a diagnostic server error if first-tenant provisioning does not produce an active membership", async () => {
    mocks.client.query
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const response = await POST(request("POST"));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: expect.stringMatching(/^The organization could not be created\. Reference: /),
    });
    expect(mocks.createTenantForUser).toHaveBeenCalledOnce();
  });

  it("does not report named organization creation as successful without the created membership", async () => {
    mocks.client.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const response = await POST(request("POST", {
      body: JSON.stringify({ name: "Engineering Team" }),
      headers: {
        "content-type": "application/json",
        "idempotency-key": "request-123",
      },
    }));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: expect.stringMatching(/^The organization could not be created\. Reference: /),
    });
  });

  it("rejects an oversized streamed body without a Content-Length header", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(2049));
      },
    });
    const streamed = new Request(endpoint, {
      method: "POST",
      headers: {
        origin,
        authorization: "Bearer native-access-token",
        "content-type": "application/json",
      },
      body,
      duplex: "half",
    } as RequestInit);

    const response = await POST(streamed);
    expect(response.status).toBe(413);
    expect(mocks.authenticateNeonUser).toHaveBeenCalledOnce();
    expect(mocks.createTenantForUser).not.toHaveBeenCalled();
    expect(mocks.client.query).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON and oversized request bodies", async () => {
    const malformed = await POST(request("POST", {
      body: "{",
      headers: { "content-type": "application/json" },
    }));
    expect(malformed.status).toBe(400);

    const oversized = await POST(request("POST", {
      body: JSON.stringify({ name: "x".repeat(3000) }),
      headers: { "content-type": "application/json" },
    }));
    expect(oversized.status).toBe(413);
    expect(mocks.createTenantForUser).not.toHaveBeenCalled();
  });
});
