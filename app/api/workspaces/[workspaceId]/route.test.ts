import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  withAuthenticatedTenantTransaction: vi.fn(),
  setDatabaseTransactionIdentityContext: vi.fn(),
  membership: { tenantId: "10000000-0000-4000-8000-000000000001", userSubject: "neon-user-subject-123", role: "owner" as "owner" | "admin" | "member" | "viewer" },
  query: vi.fn(),
}));

vi.mock("../../../../src/auth/neon-managed-auth", () => ({
  authenticateNeonUser: mocks.authenticateNeonUser,
}));
vi.mock("../../../../src/db/tenant-transaction", () => ({
  withAuthenticatedTenantTransaction: mocks.withAuthenticatedTenantTransaction,
}));
vi.mock("../../../../src/db/transaction", () => ({
  setDatabaseTransactionIdentityContext: mocks.setDatabaseTransactionIdentityContext,
}));
vi.mock("../../../../src/web/tenant-context", () => ({
  TenantSelectionError: class TenantSelectionError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
}));

import { DELETE } from "./route";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const userSubject = "neon-user-subject-123";
const origin = "https://engineering-director.example";

function makeRequest(options: { authorization?: string; origin?: string } = {}) {
  const headers = new Headers({ "x-engineering-director-tenant": tenantId });
  if (options.authorization) headers.set("authorization", options.authorization);
  if (options.origin !== undefined) headers.set("origin", options.origin);
  return new Request(`${origin}/api/workspaces/${workspaceId}`, {
    method: "DELETE",
    headers,
  });
}

describe("DELETE /api/workspaces/[workspaceId]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject });
    mocks.membership = { tenantId, userSubject, role: "owner" };
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes("SELECT workspace.status")) {
        return { rows: [{ status: "active", repositoryUrl: "https://github.com/acme/project", activeOperationId: null }], rowCount: 1 };
      }
      if (sql.includes("hasActiveTasks")) {
        return { rows: [{ hasActiveTasks: false, hasActiveOperations: false, hasPendingApprovals: false }], rowCount: 1 };
      }
      return { rows: [{ id: workspaceId }], rowCount: 1 };
    });
    mocks.withAuthenticatedTenantTransaction.mockImplementation(async (_scope: unknown, work: (client: unknown, membership: unknown) => Promise<unknown>) =>
      work({ query: mocks.query }, mocks.membership),
    );
  });

  it("archives an authorized workspace and writes an audit event", async () => {
    const response = await DELETE(makeRequest({ origin }), { params: Promise.resolve({ workspaceId }) });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ workspaceId, status: "archived" });
    expect(mocks.query).toHaveBeenCalledTimes(4);
    expect(mocks.query.mock.calls[0]?.[0]).toContain("FOR UPDATE OF workspace");
    expect(mocks.setDatabaseTransactionIdentityContext).toHaveBeenCalledWith(
      expect.anything(),
      { kind: "tenant", userSubject, tenantId, workspaceId, purpose: "archive" },
    );
    expect(mocks.query.mock.calls[1]?.[0]).toContain("hasActiveTasks");
    expect(mocks.query.mock.calls[2]?.[0]).toContain("status = 'archived'");
    expect(mocks.query.mock.calls[3]?.[0]).toContain("'workspace.archived'");
  });

  it("allows a native bearer request with no Origin header", async () => {
    const response = await DELETE(makeRequest({ authorization: "Bearer native-token" }), { params: Promise.resolve({ workspaceId }) });
    expect(response.status).toBe(200);
  });

  it("rejects cross-origin cookie-authenticated requests before authentication", async () => {
    const response = await DELETE(makeRequest({ origin: "https://attacker.example" }), { params: Promise.resolve({ workspaceId }) });
    expect(response.status).toBe(403);
    expect(mocks.authenticateNeonUser).not.toHaveBeenCalled();
  });

  it("restricts deletion to owners and admins", async () => {
    mocks.membership = { tenantId, userSubject, role: "member" };
    const response = await DELETE(makeRequest({ origin }), { params: Promise.resolve({ workspaceId }) });
    expect(response.status).toBe(403);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("archives a quarantined workspace through the read-only archive context", async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{ status: "quarantined", repositoryUrl: "https://github.com/acme/project", activeOperationId: null }],
      rowCount: 1,
    });
    const response = await DELETE(makeRequest({ origin }), { params: Promise.resolve({ workspaceId }) });
    expect(response.status).toBe(200);
    expect(mocks.setDatabaseTransactionIdentityContext).toHaveBeenCalledWith(
      expect.anything(),
      { kind: "tenant", userSubject, tenantId, workspaceId, purpose: "archive" },
    );
  });

  it("refuses to archive a workspace with an active operation", async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{ status: "active", repositoryUrl: "https://github.com/acme/project", activeOperationId: "70000000-0000-4000-8000-000000000007" }],
      rowCount: 1,
    });
    const response = await DELETE(makeRequest({ origin }), { params: Promise.resolve({ workspaceId }) });
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ error: expect.stringContaining("active operation") });
    expect(mocks.query).toHaveBeenCalledOnce();
  });

  it("refuses to archive while durable tasks, operations, or approvals remain active", async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{ status: "active", repositoryUrl: "https://github.com/acme/project", activeOperationId: null }],
      rowCount: 1,
    }).mockResolvedValueOnce({
      rows: [{ hasActiveTasks: true, hasActiveOperations: false, hasPendingApprovals: false }],
      rowCount: 1,
    });
    const response = await DELETE(makeRequest({ origin }), { params: Promise.resolve({ workspaceId }) });
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ error: expect.stringContaining("active operation") });
    expect(mocks.query).toHaveBeenCalledTimes(2);
  });

  it("returns not found for a workspace outside the selected tenant", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const response = await DELETE(makeRequest({ origin }), { params: Promise.resolve({ workspaceId }) });
    expect(response.status).toBe(404);
  });

  it("makes repeated deletion idempotent for an already archived workspace", async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{ status: "archived", repositoryUrl: "https://github.com/acme/project", activeOperationId: null }],
      rowCount: 1,
    });
    const response = await DELETE(makeRequest({ origin }), { params: Promise.resolve({ workspaceId }) });
    expect(response.status).toBe(200);
    expect(mocks.query).toHaveBeenCalledOnce();
  });
});
