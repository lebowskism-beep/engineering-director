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
  currentStatus: "active" as "active" | "paused" | "revoked",
}));

vi.mock("../../../../../../src/auth/neon-managed-auth", () => ({
  authenticateNeonUser: mocks.authenticateNeonUser,
}));
vi.mock("../../../../../../src/db/tenant-transaction", () => ({
  withAuthenticatedTenantTransaction: mocks.withAuthenticatedTenantTransaction,
}));
vi.mock("../../../../../../src/db/transaction", () => ({
  setDatabaseTransactionIdentityContext: mocks.setDatabaseTransactionIdentityContext,
}));
vi.mock("../../../../../../src/web/tenant-context", () => ({
  TenantSelectionError: class TenantSelectionError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
}));

import { DELETE, PATCH } from "./route";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const workerId = "30000000-0000-4000-8000-000000000003";
const userSubject = "neon-user-subject-123";
const origin = "https://engineering-director.example";
const endpoint = `${origin}/api/workspaces/${workspaceId}/workers/${workerId}`;
const params = { params: Promise.resolve({ workspaceId, workerId }) };

function request(method: "PATCH" | "DELETE", body?: string) {
  const headers = new Headers({ origin });
  if (body !== undefined) headers.set("content-type", "application/json");
  return new Request(endpoint, { method, headers, ...(body !== undefined ? { body } : {}) });
}

describe("workspace worker lifecycle API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.membership = { tenantId, userSubject, role: "owner" };
    mocks.currentStatus = "active";
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject });
    mocks.query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes("SELECT status FROM app.local_workers")) {
        return { rows: [{ status: mocks.currentStatus }], rowCount: 1 };
      }
      if (sql.includes("UPDATE app.local_workers")) {
        mocks.currentStatus = String(values?.[3]) as "active" | "paused" | "revoked";
        return { rows: [{ status: mocks.currentStatus }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });
    mocks.withAuthenticatedTenantTransaction.mockImplementation(
      async (_scope: unknown, work: (client: unknown, membership: unknown) => Promise<unknown>) =>
        work({ query: mocks.query }, mocks.membership),
    );
  });

  it("pauses and resumes a worker through explicit status transitions", async () => {
    const paused = await PATCH(request("PATCH", JSON.stringify({ status: "paused" })), params);
    expect(paused.status).toBe(200);
    await expect(paused.json()).resolves.toEqual({ workerId, status: "paused" });
    const resumed = await PATCH(request("PATCH", JSON.stringify({ status: "active" })), params);
    expect(resumed.status).toBe(200);
    await expect(resumed.json()).resolves.toEqual({ workerId, status: "active" });
    const auditEvents = mocks.query.mock.calls
      .filter(([sql]) => String(sql).includes("INSERT INTO app.audit_events"));
    expect(auditEvents).toHaveLength(2);
    expect(auditEvents.map(([sql, values]) => [String(sql).includes("worker.paused"), values?.[3]])).toEqual([
      [true, "worker.paused"],
      [false, "worker.resumed"],
    ]);
  });

  it("irreversibly revokes a worker and makes repeated revocation idempotent", async () => {
    const revoked = await DELETE(request("DELETE"), params);
    expect(revoked.status).toBe(200);
    await expect(revoked.json()).resolves.toEqual({ workerId, status: "revoked" });
    const repeated = await DELETE(request("DELETE"), params);
    expect(repeated.status).toBe(200);
    await expect(repeated.json()).resolves.toEqual({ workerId, status: "revoked" });
    expect(mocks.query.mock.calls.filter(([sql]) =>
      String(sql).includes("INSERT INTO app.audit_events"),
    )).toHaveLength(1);
  });

  it("does not allow a revoked worker to be reactivated", async () => {
    mocks.currentStatus = "revoked";
    const response = await PATCH(request("PATCH", JSON.stringify({ status: "active" })), params);
    expect(response.status).toBe(409);
    expect(mocks.query).toHaveBeenCalledOnce();
  });

  it("restricts worker lifecycle changes to owners and admins", async () => {
    mocks.membership = { tenantId, userSubject, role: "member" };
    const response = await DELETE(request("DELETE"), params);
    expect(response.status).toBe(403);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("rejects invalid lifecycle state before opening a tenant transaction", async () => {
    const response = await PATCH(request("PATCH", JSON.stringify({ status: "revoked" })), params);
    expect(response.status).toBe(400);
    expect(mocks.withAuthenticatedTenantTransaction).not.toHaveBeenCalled();
  });
});
