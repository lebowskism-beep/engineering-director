import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  createWorkspaceForUser: vi.fn(),
  resolveActiveTenantForUser: vi.fn(),
  withDatabaseTransaction: vi.fn(),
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
vi.mock("../../../src/db/transaction", () => ({
  withDatabaseTransaction: mocks.withDatabaseTransaction,
}));
vi.mock("../../../src/web/tenant-context", () => ({
  resolveActiveTenantForUser: mocks.resolveActiveTenantForUser,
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
} = {}): Request {
  const headers = new Headers(options.headers);
  if (options.includeOrigin !== false) headers.set("origin", origin);
  return new Request(endpoint, {
    method,
    headers,
    ...(options.body !== undefined ? { body: options.body } : {}),
  });
}

describe("workspace API cache policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject });
    mocks.resolveActiveTenantForUser.mockResolvedValue({ tenantId, userSubject, role: "owner" });
    mocks.query.mockResolvedValue({
      rows: [{
        workspaceId,
        repositoryUrl: "https://github.com/example/project",
        status: "active",
        role: "owner",
      }],
      rowCount: 1,
    });
    mocks.withDatabaseTransaction.mockImplementation(async (work: (client: unknown) => Promise<unknown>) =>
      work({ query: mocks.query }),
    );
    mocks.createWorkspaceForUser.mockResolvedValue({
      tenantId,
      workspaceId,
      repositoryUrl: "https://github.com/example/project",
      status: "active",
      created: true,
    });
  });

  it("marks authenticated workspace listings private and non-cacheable", async () => {
    const response = await GET(request("GET"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({
      workspaces: [{ tenantId, workspaceId }],
    });
  });

  it("marks authentication failures non-cacheable", async () => {
    mocks.authenticateNeonUser.mockResolvedValue(null);
    const response = await GET(request("GET"));
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("marks workspace creation responses non-cacheable", async () => {
    const response = await POST(request("POST", {
      body: JSON.stringify({ repository: "example/project" }),
      headers: {
        "content-type": "application/json",
        "idempotency-key": "10000000-0000-4000-8000-000000000003",
      },
    }));
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
});
