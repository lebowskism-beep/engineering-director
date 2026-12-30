import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  dispatchLocalWorkerOrchestrationTask: vi.fn(),
  withAuthenticatedTenantTransaction: vi.fn(),
  setDatabaseTransactionIdentityContext: vi.fn(),
  membership: {
    tenantId: "10000000-0000-4000-8000-000000000001",
    userSubject: "neon-user-subject-123",
    role: "owner" as "owner" | "admin" | "member" | "viewer",
  },
}));

vi.mock("../../../../../../src/auth/neon-managed-auth", () => ({ authenticateNeonUser: mocks.authenticateNeonUser }));
vi.mock("../../../../../../src/orchestration/local-worker-coordinator.js", () => ({ dispatchLocalWorkerOrchestrationTask: mocks.dispatchLocalWorkerOrchestrationTask }));
vi.mock("../../../../../../src/db/tenant-transaction", () => ({ withAuthenticatedTenantTransaction: mocks.withAuthenticatedTenantTransaction }));
vi.mock("../../../../../../src/db/transaction", () => ({ setDatabaseTransactionIdentityContext: mocks.setDatabaseTransactionIdentityContext }));
vi.mock("../../../../../../src/web/tenant-context", () => ({
  TenantSelectionError: class TenantSelectionError extends Error {
    code: string;
    constructor(code: string, message: string) { super(message); this.code = code; }
  },
}));

import { POST } from "./route";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const taskId = "30000000-0000-4000-8000-000000000003";
const snapshotId = "40000000-0000-4000-8000-000000000004";
const executionGrantId = "60000000-0000-4000-8000-000000000006";
const userSubject = "neon-user-subject-123";
const origin = "https://engineering-director.example";
const params = { params: Promise.resolve({ workspaceId }) };

function request(body: unknown, headers: Record<string, string> = {}) {
  return new Request(`${origin}/api/workspaces/${workspaceId}/workers/jobs`, {
    method: "POST",
    headers: { origin, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

describe("workspace local worker job enqueue API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.membership = { tenantId, userSubject, role: "owner" };
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject });
    mocks.dispatchLocalWorkerOrchestrationTask.mockResolvedValue({ kind: "queued", taskId, orchestrationId: "70000000-0000-4000-8000-000000000007", jobId: "50000000-0000-4000-8000-000000000005", jobStatus: "queued", existing: false });
    mocks.withAuthenticatedTenantTransaction.mockImplementation(
      async (_scope: unknown, work: (client: unknown, membership: unknown) => Promise<unknown>) =>
        work({ query: vi.fn() }, mocks.membership),
    );
  });

  it("rejects external OAuth clients before accessing local worker queues", async () => {
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject, oauthClientId: "external-client" });
    const response = await POST(request({ taskId, snapshotId, executionGrantId }), params);
    expect(response.status).toBe(403);
    expect(mocks.withAuthenticatedTenantTransaction).not.toHaveBeenCalled();
  });

  it("dispatches only a task and snapshot through the transactional coordinator under owner authority", async () => {
    const response = await POST(request({ taskId, snapshotId, executionGrantId }), params);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ status: "queued", existing: false });
    expect(mocks.setDatabaseTransactionIdentityContext).toHaveBeenCalledWith(
      expect.anything(), { kind: "tenant", userSubject, tenantId, workspaceId },
    );
    expect(mocks.dispatchLocalWorkerOrchestrationTask).toHaveBeenCalledWith(expect.anything(), {
      tenantId, workspaceId, taskId, snapshotId, executionGrantId, actorSubject: userSubject,
    });
  });

  it("rejects viewers and members from this privileged execution enqueue path", async () => {
    mocks.membership.role = "member";
    const response = await POST(request({ taskId, snapshotId, executionGrantId }), params);
    expect(response.status).toBe(403);
    expect(mocks.dispatchLocalWorkerOrchestrationTask).not.toHaveBeenCalled();
  });

  it("accepts the native bearer request path without same-origin headers", async () => {
    const response = await POST(request({ taskId, snapshotId, executionGrantId }, {
      origin: "https://attacker.example",
      authorization: "Bearer native-session-token",
    }), params);
    expect(response.status).toBe(201);
    expect(mocks.dispatchLocalWorkerOrchestrationTask).toHaveBeenCalledOnce();
  });

  it("rejects enqueue without a task-specific execution grant", async () => {
    const response = await POST(request({ taskId, snapshotId }), params);
    expect(response.status).toBe(400);
    expect(mocks.dispatchLocalWorkerOrchestrationTask).not.toHaveBeenCalled();
  });

  it("rejects arbitrary command fields", async () => {
    const response = await POST(request({ taskId, snapshotId, executionGrantId, command: "rm -rf /" }), params);
    expect(response.status).toBe(400);
    expect(mocks.dispatchLocalWorkerOrchestrationTask).not.toHaveBeenCalled();
  });

  it("rejects requests without same-origin or bearer proof", async () => {
    const response = await POST(request({ taskId, snapshotId }, { origin: "https://attacker.example" }), params);
    expect(response.status).toBe(403);
    expect(mocks.authenticateNeonUser).not.toHaveBeenCalled();
  });

  it("returns a conflict when the orchestration lane or concurrency budget blocks dispatch", async () => {
    mocks.dispatchLocalWorkerOrchestrationTask.mockResolvedValue({ kind: "capacity-full", taskId, orchestrationId: "70000000-0000-4000-8000-000000000007" });
    const response = await POST(request({ taskId, snapshotId, executionGrantId }), params);
    expect(response.status).toBe(409);
    expect(mocks.dispatchLocalWorkerOrchestrationTask).toHaveBeenCalledOnce();
  });

  it("returns an existing job idempotently", async () => {
    mocks.dispatchLocalWorkerOrchestrationTask.mockResolvedValue({ kind: "queued", taskId, orchestrationId: "70000000-0000-4000-8000-000000000007", jobId: "50000000-0000-4000-8000-000000000005", jobStatus: "leased", existing: true });
    const response = await POST(request({ taskId, snapshotId, executionGrantId }), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ existing: true, status: "leased" });
  });
});
