import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  withAuthenticatedWorkspaceTransaction: vi.fn(),
  WorkspaceAccessError: class WorkspaceAccessError extends Error {},
  TenantSelectionError: class TenantSelectionError extends Error {
    code: string;
    constructor(code: string, message: string) { super(message); this.code = code; }
  },
  query: vi.fn(),
  hasActiveExternalAgentGrant: vi.fn(),
}));

vi.mock("../../../../../src/auth/neon-managed-auth", () => ({
  authenticateNeonUser: mocks.authenticateNeonUser,
}));
vi.mock("../../../../../src/db/external-agent-grants", () => ({ hasActiveExternalAgentGrant: mocks.hasActiveExternalAgentGrant }));
vi.mock("../../../../../src/db/workspace-transaction", () => ({
  withAuthenticatedWorkspaceTransaction: mocks.withAuthenticatedWorkspaceTransaction,
  WorkspaceAccessError: mocks.WorkspaceAccessError,
}));
vi.mock("../../../../../src/web/tenant-context", () => ({
  TenantSelectionError: mocks.TenantSelectionError,
}));

import { GET } from "./route";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const userSubject = "neon-user-subject-123";
const origin = "https://engineering-director.example";

function makeRequest(headers: Record<string, string> = {}) {
  return new Request(`${origin}/api/workspaces/${workspaceId}/orchestrations`, {
    headers: { authorization: "Bearer native-token", "x-engineering-director-tenant": tenantId, ...headers },
  });
}
const context = { params: Promise.resolve({ workspaceId }) };

describe("GET workspace orchestrations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject });
    mocks.hasActiveExternalAgentGrant.mockResolvedValue(true);
    mocks.query.mockResolvedValue({ rows: [{
      id: "30000000-0000-4000-8000-000000000003",
      projectName: "Project Alpha",
      status: "queued",
      createdAt: "2026-12-24T12:00:00.000Z",
      startedAt: null,
      completedAt: null,
      taskCount: 1,
      readyTaskCount: 0,
      runningTaskCount: 0,
      tasks: [{
        id: "40000000-0000-4000-8000-000000000004",
        role: "architect",
        status: "queued",
        attemptCount: 0,
        maxAttempts: 2,
      }],
    }] });
    mocks.withAuthenticatedWorkspaceTransaction.mockImplementation(async (_scope: unknown, work: (client: unknown, access: unknown) => Promise<unknown>) =>
      work({ query: mocks.query }, { tenantId, workspaceId, userSubject, role: "viewer", status: "active" }),
    );
  });

  it("returns bounded, non-sensitive orchestration and task status to read-only members", async () => {
    const response = await GET(makeRequest(), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const payload = await response.json();
    expect(payload.orchestrations[0]).toMatchObject({
      id: "30000000-0000-4000-8000-000000000003",
      projectName: "Project Alpha",
      status: "queued",
      taskCount: 1,
      tasks: [{ role: "architect", status: "queued", attemptCount: 0, maxAttempts: 2 }],
      tasksTruncated: false,
    });
    expect(JSON.stringify(payload)).not.toContain("objective");
    expect(JSON.stringify(payload)).not.toContain("acceptanceCriteria");
    expect(mocks.withAuthenticatedWorkspaceTransaction).toHaveBeenCalledWith({ userSubject, tenantId, workspaceId }, expect.any(Function));
    expect(mocks.query.mock.calls[0][0]).toContain("orchestration.tenant_id = $1::uuid");
    expect(mocks.query.mock.calls[0][0]).toContain("orchestration.workspace_id = $2::uuid");
    expect(mocks.query.mock.calls[0][0]).toContain("WHEN 'running' THEN 0");
    expect(mocks.query.mock.calls[0][0]).toContain("WHEN 'waiting-for-approval' THEN 1");
    expect(mocks.query.mock.calls[0][1]).toEqual([tenantId, workspaceId, 20, 10]);
  });

  it("labels dependency-ready tasks accurately without promoting blocked or queued work", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{
      id: "30000000-0000-4000-8000-000000000003",
      status: "running",
      createdAt: "2026-12-24T12:00:00.000Z",
      startedAt: null,
      completedAt: null,
      taskCount: 1,
      readyTaskCount: 1,
      runningTaskCount: 0,
      tasks: [{
        id: "40000000-0000-4000-8000-000000000004",
        role: "developer",
        status: "ready",
        attemptCount: 0,
        maxAttempts: 2,
      }],
    }] });
    const response = await GET(makeRequest(), context);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      orchestrations: [{ status: "ready", tasks: [{ status: "ready" }] }],
    });
  });

  it("preserves running status when a worker is actually executing a task", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{
      id: "30000000-0000-4000-8000-000000000003",
      status: "running",
      createdAt: "2026-12-24T12:00:00.000Z",
      startedAt: "2026-12-24T12:01:00.000Z",
      completedAt: null,
      taskCount: 1,
      readyTaskCount: 0,
      runningTaskCount: 1,
      tasks: [{
        id: "40000000-0000-4000-8000-000000000004",
        role: "developer",
        status: "running",
        attemptCount: 1,
        maxAttempts: 2,
      }],
    }] });
    const response = await GET(makeRequest(), context);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      orchestrations: [{ status: "running", tasks: [{ status: "running" }] }],
    });
  });

  it("keeps orchestration queued when no task is dependency-ready", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{
      id: "30000000-0000-4000-8000-000000000003",
      status: "running",
      createdAt: "2026-12-24T12:00:00.000Z",
      startedAt: null,
      completedAt: null,
      taskCount: 1,
      readyTaskCount: 0,
      runningTaskCount: 0,
      tasks: [{
        id: "40000000-0000-4000-8000-000000000004",
        role: "developer",
        status: "queued",
        attemptCount: 0,
        maxAttempts: 2,
      }],
    }] });
    const response = await GET(makeRequest(), context);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      orchestrations: [{ status: "queued", tasks: [{ status: "queued" }] }],
    });
  });

  it("requires a user-approved project.read grant for external OAuth clients", async () => {
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject, oauthClientId: "approved-client" });
    mocks.hasActiveExternalAgentGrant.mockResolvedValue(false);
    const response = await GET(makeRequest(), context);
    expect(response.status).toBe(403);
    expect(mocks.hasActiveExternalAgentGrant).toHaveBeenCalledWith(expect.anything(), {
      tenantId, workspaceId, actorSubject: userSubject, oauthClientId: "approved-client", capability: "project.read",
    });
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated requests before database access", async () => {
    mocks.authenticateNeonUser.mockResolvedValue(null);
    const response = await GET(makeRequest(), context);
    expect(response.status).toBe(401);
    expect(mocks.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();
  });

  it("rejects cross-origin cookie requests", async () => {
    const response = await GET(makeRequest({ authorization: "", origin: "https://attacker.example" }), context);
    expect(response.status).toBe(403);
    expect(mocks.authenticateNeonUser).not.toHaveBeenCalled();
  });

  it("does not expose orchestration status outside active workspace membership", async () => {
    mocks.withAuthenticatedWorkspaceTransaction.mockRejectedValue(new mocks.WorkspaceAccessError());
    const response = await GET(makeRequest(), context);
    expect(response.status).toBe(404);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("preserves tenant-selection errors from the signed membership lookup", async () => {
    mocks.withAuthenticatedWorkspaceTransaction.mockRejectedValue(
      new mocks.TenantSelectionError("invalid_tenant", "The selected tenant is invalid."),
    );
    const response = await GET(makeRequest(), context);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: "invalid_tenant" });
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("rejects malformed workspace identifiers", async () => {
    const response = await GET(makeRequest(), { params: Promise.resolve({ workspaceId: "not-a-uuid" }) });
    expect(response.status).toBe(400);
    expect(mocks.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();
  });
});
