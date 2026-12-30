import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  withAuthenticatedTenantTransaction: vi.fn(),
  setDatabaseTransactionIdentityContext: vi.fn(),
  cancelLocalWorkerJob: vi.fn(),
  TenantSelectionError: class TenantSelectionError extends Error {
    code: string;
    constructor(message: string, code: string) { super(message); this.code = code; }
  },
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
vi.mock("../../../../../../src/db/local-worker-jobs.js", () => ({
  cancelLocalWorkerJob: mocks.cancelLocalWorkerJob,
}));
vi.mock("../../../../../../src/web/tenant-context", () => ({
  TenantSelectionError: mocks.TenantSelectionError,
}));

import { DELETE, GET } from "./route";

const identity = { userSubject: "workspace-owner" };
const membership = { tenantId: "11000000-0000-4000-8000-000000000001", role: "owner" };
const workspaceId = "22000000-0000-4000-8000-000000000002";
const jobId = "66000000-0000-4000-8000-000000000006";

function request(method: "GET" | "DELETE" = "DELETE", origin = "https://apprentice.example") {
  return new Request(`https://apprentice.example/api/workspaces/${workspaceId}/worker-jobs/${jobId}`, {
    method,
    headers: { origin, "x-engineering-director-tenant": membership.tenantId },
  });
}

describe("workspace worker job status endpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateNeonUser.mockResolvedValue(identity);
    mocks.withAuthenticatedTenantTransaction.mockImplementation(async (_scope, work) =>
      work({ query: vi.fn().mockResolvedValue({ rows: [{
        jobId, status: "passed", capability: "node_builtin_tests",
        attemptCount: 1, maxAttempts: 2, resultStatus: "passed", exitCode: 0,
      }], rowCount: 1 }), release: vi.fn() }, membership));
  });

  it("returns bounded job and result metadata to an owner", async () => {
    const response = await GET(request("GET"), { params: Promise.resolve({ workspaceId, jobId }) });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      job: expect.objectContaining({
        jobId, status: "passed", capability: "node_builtin_tests",
        attemptCount: 1, resultStatus: "passed", exitCode: 0,
      }),
    });
  });

  it("rejects non-owner members and missing jobs", async () => {
    mocks.withAuthenticatedTenantTransaction.mockImplementationOnce(async (_scope, work) =>
      work({ query: vi.fn(), release: vi.fn() }, { ...membership, role: "member" }));
    const forbidden = await GET(request(), { params: Promise.resolve({ workspaceId, jobId }) });
    expect(forbidden.status).toBe(403);

    mocks.withAuthenticatedTenantTransaction.mockImplementationOnce(async (_scope, work) =>
      work({ query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }), release: vi.fn() }, membership));
    const missing = await GET(request(), { params: Promise.resolve({ workspaceId, jobId }) });
    expect(missing.status).toBe(404);
  });
});

describe("workspace worker job cancellation endpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateNeonUser.mockResolvedValue(identity);
    mocks.withAuthenticatedTenantTransaction.mockImplementation(async (_scope, work) =>
      work({ query: vi.fn(), release: vi.fn() }, membership));
    mocks.cancelLocalWorkerJob.mockResolvedValue({ kind: "cancelled" });
  });

  it("allows an owner to cancel a job in the selected workspace", async () => {
    const response = await DELETE(request(), {
      params: Promise.resolve({ workspaceId, jobId }),
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ jobId, status: "cancelled" });
    expect(mocks.setDatabaseTransactionIdentityContext).toHaveBeenCalledWith(
      expect.anything(),
      {
        kind: "tenant",
        userSubject: identity.userSubject,
        tenantId: membership.tenantId,
        workspaceId,
      },
    );
    expect(mocks.cancelLocalWorkerJob).toHaveBeenCalledWith(expect.anything(), {
      tenantId: membership.tenantId,
      workspaceId,
      jobId,
      actorSubject: identity.userSubject,
    });
  });

  it("rejects non-owner/admin members", async () => {
    mocks.withAuthenticatedTenantTransaction.mockImplementationOnce(async (_scope, work) =>
      work({ query: vi.fn(), release: vi.fn() }, { ...membership, role: "member" }));
    const response = await DELETE(request(), { params: Promise.resolve({ workspaceId, jobId }) });
    expect(response.status).toBe(403);
    expect(mocks.cancelLocalWorkerJob).not.toHaveBeenCalled();
  });

  it("requires same-origin or native bearer authorization", async () => {
    const response = await DELETE(request("DELETE", "https://attacker.example"), {
      params: Promise.resolve({ workspaceId, jobId }),
    });
    expect(response.status).toBe(403);
    expect(mocks.authenticateNeonUser).not.toHaveBeenCalled();
  });

  it("rejects malformed IDs and maps missing or terminal jobs", async () => {
    const invalid = await DELETE(request(), {
      params: Promise.resolve({ workspaceId: "bad", jobId }),
    });
    expect(invalid.status).toBe(400);

    mocks.cancelLocalWorkerJob.mockResolvedValueOnce({ kind: "not-found" });
    const missing = await DELETE(request(), { params: Promise.resolve({ workspaceId, jobId }) });
    expect(missing.status).toBe(404);

    mocks.cancelLocalWorkerJob.mockResolvedValueOnce({ kind: "already-terminal" });
    const terminal = await DELETE(request(), { params: Promise.resolve({ workspaceId, jobId }) });
    expect(terminal.status).toBe(409);
  });

  it("returns a generic response for expired sign-in and database errors", async () => {
    mocks.authenticateNeonUser.mockRejectedValueOnce(new Error("invalid or expired token"));
    const expired = await DELETE(request(), { params: Promise.resolve({ workspaceId, jobId }) });
    expect(expired.status).toBe(401);

    mocks.withAuthenticatedTenantTransaction.mockRejectedValueOnce(new Error("database details"));
    const unavailable = await DELETE(request(), { params: Promise.resolve({ workspaceId, jobId }) });
    expect(unavailable.status).toBe(503);
    await expect(unavailable.json()).resolves.toEqual({ error: "The worker job could not be cancelled." });
  });
});
