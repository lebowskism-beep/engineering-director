import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  revokeLocalWorkerTaskExecution: vi.fn(),
  withAuthenticatedTenantTransaction: vi.fn(),
  setDatabaseTransactionIdentityContext: vi.fn(),
  membership: {
    tenantId: "10000000-0000-4000-8000-000000000001",
    userSubject: "neon-user-subject-123",
    role: "owner" as "owner" | "admin" | "member" | "viewer",
  },
}));

vi.mock("../../../../../../../src/auth/neon-managed-auth", () => ({ authenticateNeonUser: mocks.authenticateNeonUser }));
vi.mock("../../../../../../../src/db/local-worker-execution-grants.js", () => ({ revokeLocalWorkerTaskExecution: mocks.revokeLocalWorkerTaskExecution }));
vi.mock("../../../../../../../src/db/tenant-transaction", () => ({ withAuthenticatedTenantTransaction: mocks.withAuthenticatedTenantTransaction }));
vi.mock("../../../../../../../src/db/transaction", () => ({ setDatabaseTransactionIdentityContext: mocks.setDatabaseTransactionIdentityContext }));
vi.mock("../../../../../../../src/web/tenant-context", () => ({
  TenantSelectionError: class TenantSelectionError extends Error {
    code: string;
    constructor(code: string, message: string) { super(message); this.code = code; }
  },
}));

import { DELETE } from "./route";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const grantId = "30000000-0000-4000-8000-000000000003";
const userSubject = "neon-user-subject-123";
const origin = "https://engineering-director.example";
const params = { params: Promise.resolve({ workspaceId, grantId }) };

function request(headers: Record<string, string> = {}) {
  return new Request(`${origin}/api/workspaces/${workspaceId}/workers/execution-grants/${grantId}`, {
    method: "DELETE", headers: { origin, ...headers },
  });
}

describe("task execution grant revocation API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.membership = { tenantId, userSubject, role: "owner" };
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject });
    mocks.revokeLocalWorkerTaskExecution.mockResolvedValue(true);
    mocks.withAuthenticatedTenantTransaction.mockImplementation(
      async (_scope: unknown, work: (client: unknown, membership: unknown) => Promise<unknown>) =>
        work({ query: vi.fn() }, mocks.membership),
    );
  });

  it("revokes only the current user's unused grant and records tenant context", async () => {
    const response = await DELETE(request(), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ revoked: true });
    expect(mocks.revokeLocalWorkerTaskExecution).toHaveBeenCalledWith(expect.anything(), {
      tenantId, workspaceId, grantId, actorSubject: userSubject,
    });
  });

  it("rejects non-admin workspace members", async () => {
    mocks.membership.role = "member";
    const response = await DELETE(request(), params);
    expect(response.status).toBe(403);
    expect(mocks.revokeLocalWorkerTaskExecution).not.toHaveBeenCalled();
  });

  it("reports consumed, expired, or non-owned grants as unavailable", async () => {
    mocks.revokeLocalWorkerTaskExecution.mockResolvedValue(false);
    const response = await DELETE(request(), params);
    expect(response.status).toBe(409);
  });

  it("rejects cross-origin requests without native bearer proof", async () => {
    const response = await DELETE(request({ origin: "https://attacker.example" }), params);
    expect(response.status).toBe(403);
    expect(mocks.authenticateNeonUser).not.toHaveBeenCalled();
  });

  it("accepts the native bearer path", async () => {
    const response = await DELETE(request({
      origin: "https://attacker.example", authorization: "Bearer native-session-token",
    }), params);
    expect(response.status).toBe(200);
    expect(mocks.revokeLocalWorkerTaskExecution).toHaveBeenCalledOnce();
  });
});
