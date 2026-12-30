import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  createWorkspaceForUser: vi.fn(),
  withAuthenticatedTenantTransaction: vi.fn(),
  query: vi.fn(),
}));

vi.mock("../../../src/auth/neon-managed-auth", () => ({
  authenticateNeonUser: mocks.authenticateNeonUser,
}));
vi.mock("../../../src/db/workspace-provisioning", () => ({
  createWorkspaceForUser: mocks.createWorkspaceForUser,
  WorkspaceProvisioningError: class WorkspaceProvisioningError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
}));
vi.mock("../../../src/db/tenant-transaction", () => ({
  withAuthenticatedTenantTransaction: mocks.withAuthenticatedTenantTransaction,
}));
vi.mock("../../../src/web/tenant-context", () => ({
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
const endpoint = `${origin}/api/workspaces`;

function request(method: "GET" | "POST", options: {
  body?: string;
  headers?: Record<string, string>;
  includeOrigin?: boolean;
  url?: string;
} = {}): Request {
  const headers = new Headers(options.headers);
  if (options.includeOrigin !== false) headers.set("origin", origin);
  return new Request(options.url ?? endpoint, {
    method,
    headers,
    ...(options.body !== undefined ? { body: options.body } : {}),
  });
}

const validCreateHeaders = {
  "content-type": "application/json",
  "idempotency-key": "10000000-0000-4000-8000-000000000003",
};

describe("workspace API cache policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject });
    mocks.query.mockResolvedValue({
      rows: [{
        workspaceId,
        repositoryUrl: "https://github.com/example/project",
        status: "active",
        role: "owner",
      }],
      rowCount: 1,
    });
    mocks.withAuthenticatedTenantTransaction.mockImplementation(async (_scope: unknown, work: (client: unknown, membership: unknown) => Promise<unknown>) =>
      work({ query: mocks.query }, { tenantId, userSubject, role: "owner" }),
    );
    mocks.createWorkspaceForUser.mockResolvedValue({
      tenantId,
      workspaceId,
      repositoryUrl: "https://github.com/example/project",
      status: "active",
      created: true,
    });
  });

  it("rejects external OAuth clients from workspace listing and creation", async () => {
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject, oauthClientId: "external-client" });
    const response = await GET(request("GET"));
    expect(response.status).toBe(403);
    expect(mocks.withAuthenticatedTenantTransaction).not.toHaveBeenCalled();
  });

  it("marks authenticated workspace listings private and non-cacheable", async () => {
    const response = await GET(request("GET"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({
      workspaces: [{ tenantId, workspaceId }],
    });
  });

  it("does not request row locks when listing workspaces", async () => {
    const response = await GET(request("GET"));
    expect(response.status).toBe(200);
    const sql = String(mocks.query.mock.calls[0]?.[0] ?? "");
    expect(sql).not.toMatch(/\bFOR\s+(?:UPDATE|SHARE)\b/i);
  });

  it("marks authentication failures non-cacheable", async () => {
    mocks.authenticateNeonUser.mockResolvedValue(null);
    const response = await GET(request("GET"));
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("marks same-origin workspace creation responses non-cacheable", async () => {
    const response = await POST(request("POST", {
      body: JSON.stringify({ repository: "example/project" }),
      headers: validCreateHeaders,
    }));
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({
      workspace: { tenantId, workspaceId, status: "active", role: "owner" },
    });
  });

  it("accepts native bearer-authenticated workspace creation with a native Origin header", async () => {
    const response = await POST(request("POST", {
      url: "https://api.example.test/api/workspaces",
      body: JSON.stringify({ repository: "example/project" }),
      headers: {
        ...validCreateHeaders,
        authorization: "Bearer verified-native-session-token",
        "x-engineering-director-tenant": tenantId,
      },
    }));
    expect(response.status).toBe(201);
    expect(mocks.authenticateNeonUser).toHaveBeenCalledOnce();
    expect(mocks.createWorkspaceForUser).toHaveBeenCalledOnce();
    await expect(response.json()).resolves.toMatchObject({
      workspace: { tenantId, workspaceId, status: "active", role: "owner" },
    });
  });

  it("rejects oversized streamed workspace creation without a Content-Length header", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(4097));
      },
    });
    const streamed = new Request(endpoint, {
      method: "POST",
      headers: {
        origin,
        authorization: "Bearer native-access-token",
        ...validCreateHeaders,
      },
      body,
      duplex: "half",
    } as RequestInit);

    const response = await POST(streamed);
    expect(response.status).toBe(413);
    expect(mocks.authenticateNeonUser).toHaveBeenCalledOnce();
    expect(mocks.withAuthenticatedTenantTransaction).not.toHaveBeenCalled();
    expect(mocks.createWorkspaceForUser).not.toHaveBeenCalled();
  });

  it("rejects cross-origin cookie-authenticated workspace creation", async () => {
    const response = await POST(request("POST", {
      url: "https://api.example.test/api/workspaces",
      body: JSON.stringify({ repository: "example/project" }),
      headers: validCreateHeaders,
    }));
    expect(response.status).toBe(403);
    expect(mocks.authenticateNeonUser).not.toHaveBeenCalled();
  });
});
