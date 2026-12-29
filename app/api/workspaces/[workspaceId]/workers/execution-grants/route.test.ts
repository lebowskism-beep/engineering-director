import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  grantLocalWorkerTaskExecution: vi.fn(),
  withAuthenticatedTenantTransaction: vi.fn(),
  setDatabaseTransactionIdentityContext: vi.fn(),
  membership: {
    tenantId: "10000000-0000-4000-8000-000000000001",
    userSubject: "neon-user-subject-123",
    role: "owner" as "owner" | "admin" | "member" | "viewer",
  },
}));

vi.mock("../../../../../../src/auth/neon-managed-auth", () => ({ authenticateNeonUser: mocks.authenticateNeonUser }));
vi.mock("../../../../../../src/db/local-worker-execution-grants.js", () => ({ grantLocalWorkerTaskExecution: mocks.grantLocalWorkerTaskExecution }));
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
const userSubject = "neon-user-subject-123";
const origin = "https://engineering-director.example";
const params = { params: Promise.resolve({ workspaceId }) };
function request(body: unknown, headers: Record<string, string> = {}) {
  return new Request(`${origin}/api/workspaces/${workspaceId}/workers/execution-grants`, {
    method: "POST",
    headers: { origin, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

describe("task-specific local worker execution grant API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.membership = { tenantId, userSubject, role: "owner" };
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject });
    mocks.grantLocalWorkerTaskExecution.mockResolvedValue({
      grantId: "60000000-0000-4000-8000-000000000006",
      taskDigest: "a".repeat(64),
      expiresAt: 1_900_000_000_000,
      snapshotId, snapshotSha256: "b".repeat(64), workspaceRevision: 12,
    });
    mocks.withAuthenticatedTenantTransaction.mockImplementation(
      async (_scope: unknown, work: (client: unknown, membership: unknown) => Promise<unknown>) =>
        work({ query: vi.fn() }, mocks.membership),
    );
  });

  it("records explicit owner approval for one task and fixed capability", async () => {
    const response = await POST(request({ taskId, snapshotId }), params);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      grantId: "60000000-0000-4000-8000-000000000006",
      capability: "node_builtin_tests",
    });
    expect(mocks.grantLocalWorkerTaskExecution).toHaveBeenCalledWith(expect.anything(), {
      tenantId, workspaceId, taskId, snapshotId, actorSubject: userSubject,
    });
  });

  it("rejects members and viewers", async () => {
    mocks.membership.role = "member";
    const response = await POST(request({ taskId, snapshotId }), params);
    expect(response.status).toBe(403);
    expect(mocks.grantLocalWorkerTaskExecution).not.toHaveBeenCalled();
  });

  it("rejects extra fields and arbitrary capability requests", async () => {
    const response = await POST(request({ taskId, snapshotId, capability: "shell" }), params);
    expect(response.status).toBe(400);
    expect(mocks.grantLocalWorkerTaskExecution).not.toHaveBeenCalled();
  });

  it("rejects cross-origin requests without native bearer proof", async () => {
    const response = await POST(request({ taskId, snapshotId }, { origin: "https://attacker.example" }), params);
    expect(response.status).toBe(403);
    expect(mocks.authenticateNeonUser).not.toHaveBeenCalled();
  });

  it("accepts the native bearer path", async () => {
    const response = await POST(request({ taskId, snapshotId }, {
      origin: "https://attacker.example", authorization: "Bearer native-session-token",
    }), params);
    expect(response.status).toBe(201);
    expect(mocks.grantLocalWorkerTaskExecution).toHaveBeenCalledOnce();
  });
});
