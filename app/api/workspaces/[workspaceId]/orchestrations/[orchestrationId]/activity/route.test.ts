import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateNeonUser: vi.fn(),
  withAuthenticatedWorkspaceTransaction: vi.fn(),
  WorkspaceAccessError: class WorkspaceAccessError extends Error {},
  query: vi.fn(),
  hasActiveExternalAgentGrant: vi.fn(),
}));

vi.mock("../../../../../../../src/auth/neon-managed-auth", () => ({
  authenticateNeonUser: mocks.authenticateNeonUser,
}));
vi.mock("../../../../../../../src/db/external-agent-grants", () => ({ hasActiveExternalAgentGrant: mocks.hasActiveExternalAgentGrant }));
vi.mock("../../../../../../../src/db/workspace-transaction", () => ({
  withAuthenticatedWorkspaceTransaction: mocks.withAuthenticatedWorkspaceTransaction,
  WorkspaceAccessError: mocks.WorkspaceAccessError,
}));
vi.mock("../../../../../../../src/web/tenant-context", () => ({
  TenantSelectionError: class TenantSelectionError extends Error {
    code: string;
    constructor(code: string, message: string) { super(message); this.code = code; }
  },
}));

import { GET } from "./route";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const orchestrationId = "30000000-0000-4000-8000-000000000003";
const userSubject = "neon-user-subject-123";
const origin = "https://engineering-director.example";

function makeRequest(path = "", headers: Record<string, string> = {}) {
  return new Request(`${origin}/api/workspaces/${workspaceId}/orchestrations/${orchestrationId}/activity${path}`, {
    headers: { authorization: "Bearer native-token", "x-engineering-director-tenant": tenantId, ...headers },
  });
}
const context = { params: Promise.resolve({ workspaceId, orchestrationId }) };

describe("GET orchestration task activity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject });
    mocks.hasActiveExternalAgentGrant.mockResolvedValue(true);
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM app.agent_orchestrations")) return { rows: [{ id: orchestrationId }], rowCount: 1 };
      return { rows: [{
        id: "10", taskId: "40000000-0000-4000-8000-000000000004",
        eventType: "task.status_changed", actorKind: "worker", actorRef: "worker-1",
        fromStatus: "running", toStatus: "succeeded", summary: "Task completed successfully",
        details: { role: "developer", attempt: 1 }, occurredAt: "2026-12-24T12:00:00.000Z",
      }], rowCount: 1 };
    });
    mocks.withAuthenticatedWorkspaceTransaction.mockImplementation(async (_scope: unknown, work: (client: unknown, access: unknown) => Promise<unknown>) =>
      work({ query: mocks.query }, { tenantId, workspaceId, userSubject, role: "viewer", status: "active" }),
    );
  });

  it("returns a bounded chronological activity page for an authorized read-only member", async () => {
    const response = await GET(makeRequest(), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({
      events: [{ id: "10", eventType: "task.status_changed", actor: { kind: "worker", ref: "worker-1" }, toStatus: "succeeded" }],
      page: { limit: 30, hasMore: false, nextCursor: null },
    });
    expect(mocks.query.mock.calls[1]?.[0]).toContain("ORDER BY id ASC");
    expect(mocks.query.mock.calls[1]?.[0]).toContain("tenant_id = $1::uuid");
    expect(mocks.query.mock.calls[1]?.[0]).toContain("workspace_id = $2::uuid");
    expect(mocks.query.mock.calls[1]?.[0]).toContain("orchestration_id = $3::uuid");
    expect(mocks.query.mock.calls[1]?.[1]).toEqual([tenantId, workspaceId, orchestrationId, null, 31]);
    expect(mocks.withAuthenticatedWorkspaceTransaction).toHaveBeenCalledWith(
      { userSubject, tenantId, workspaceId }, expect.any(Function),
    );
  });

  it("requires a user-approved project.read grant before exposing task activity", async () => {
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
    const response = await GET(makeRequest("", { authorization: "", origin: "https://attacker.example" }), context);
    expect(response.status).toBe(403);
    expect(mocks.authenticateNeonUser).not.toHaveBeenCalled();
  });

  it("does not expose events for a workspace outside the caller's active membership", async () => {
    mocks.withAuthenticatedWorkspaceTransaction.mockRejectedValue(new mocks.WorkspaceAccessError());
    const response = await GET(makeRequest(), context);
    expect(response.status).toBe(404);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("requires an active workspace before returning history", async () => {
    mocks.withAuthenticatedWorkspaceTransaction.mockRejectedValue(new mocks.WorkspaceAccessError());
    const response = await GET(makeRequest(), context);
    expect(response.status).toBe(404);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("rejects invalid and out-of-range cursors and page sizes", async () => {
    expect((await GET(makeRequest("?after=-1"), context)).status).toBe(400);
    expect((await GET(makeRequest("?after=9223372036854775808"), context)).status).toBe(400);
    expect((await GET(makeRequest("?limit=51"), context)).status).toBe(400);
    expect(mocks.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();
  });

  it("accepts the maximum signed PostgreSQL bigint cursor", async () => {
    const response = await GET(makeRequest("?after=9223372036854775807"), context);
    expect(response.status).toBe(200);
    expect(mocks.query.mock.calls[1]?.[1]).toEqual([
      tenantId, workspaceId, orchestrationId, "9223372036854775807", 31,
    ]);
  });

  it("returns not found for an orchestration outside the selected workspace", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const response = await GET(makeRequest(), context);
    expect(response.status).toBe(404);
    expect(mocks.query).toHaveBeenCalledOnce();
  });

  it("returns only the requested page and a continuation cursor", async () => {
    const rows = Array.from({ length: 3 }, (_, index) => ({
      id: String(index + 1), taskId: "40000000-0000-4000-8000-000000000004",
      eventType: "task.created", actorKind: "system", actorRef: null,
      fromStatus: null, toStatus: "queued", summary: "Task queued",
      details: {}, occurredAt: "2026-12-24T12:00:00.000Z",
    }));
    mocks.query.mockResolvedValueOnce({ rows: [{ id: orchestrationId }], rowCount: 1 })
      .mockResolvedValueOnce({ rows, rowCount: 3 });
    const response = await GET(makeRequest("?limit=2"), context);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      events: [{ id: "1" }, { id: "2" }],
      page: { limit: 2, hasMore: true, nextCursor: "2" },
    });
  });
});
