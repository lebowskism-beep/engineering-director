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
  createDurableOrchestrationStore: vi.fn(),
  cancelProjectRun: vi.fn(),
}));

vi.mock("../../../../../../src/auth/neon-managed-auth", () => ({ authenticateNeonUser: mocks.authenticateNeonUser }));
vi.mock("../../../../../../src/db/workspace-transaction", () => ({
  withAuthenticatedWorkspaceTransaction: mocks.withAuthenticatedWorkspaceTransaction,
  WorkspaceAccessError: mocks.WorkspaceAccessError,
}));
vi.mock("../../../../../../src/web/tenant-context", () => ({ TenantSelectionError: mocks.TenantSelectionError }));
vi.mock("../../../../../../src/orchestration/durable-orchestration-store.js", () => ({ createDurableOrchestrationStore: mocks.createDurableOrchestrationStore }));

import { GET, POST } from "./route";
import { APPRENTICE_OAUTH_TOOL_SCOPES } from "../../../../../../src/auth/oauth-tool-scopes";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const orchestrationId = "30000000-0000-4000-8000-000000000003";
const userSubject = "neon-user-subject-123";
const origin = "https://engineering-director.example";
const context = { params: Promise.resolve({ workspaceId, orchestrationId }) };

function makeRequest(headers: Record<string, string> = {}) {
  return new Request(`${origin}/api/workspaces/${workspaceId}/orchestrations/${orchestrationId}`, {
    headers: { authorization: "Bearer native-token", "x-engineering-director-tenant": tenantId, ...headers },
  });
}

const projectRun = {
  id: orchestrationId, tenantId, workspaceId,
  projectName: "Apprentice Control Center", objective: "Deliver a usable project dashboard",
  brief: { projectName: "Apprentice Control Center" },
  planSnapshot: { phases: [{ name: "Project read API" }] },
  acceptanceCriteria: ["Tenant scoped", "Read-only access"],
  requestKey: "brief-request-001", sourceRevision: "abc123",
  planVersion: "plan-v1", status: "running", maxConcurrency: 3,
  taskCounts: { queued: 2, running: 1, succeeded: 4 },
  activityEvents: [{"id":"d4000000-0000-4000-8000-000000000004","eventType":"orchestration.status_changed","actorKind":"system","fromStatus":"queued","toStatus":"running","summary":"Project run started","occurredAt":"2026-12-29T10:01:00.000Z"}],
  createdAt: "2026-12-29T10:00:00.000Z", updatedAt: "2026-12-29T10:05:00.000Z",
  startedAt: "2026-12-29T10:01:00.000Z", completedAt: null,
};

describe("GET durable project run", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject });
    mocks.query.mockReset();
    mocks.withAuthenticatedWorkspaceTransaction.mockImplementation(async (_scope: unknown, work: (client: unknown, access: unknown) => Promise<unknown>) =>
      work({ query: mocks.query }, { tenantId, workspaceId, userSubject, role: "viewer", status: "active" }),
    );
  });

  it("returns the persisted brief, plan, acceptance criteria and live task counts to a viewer", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [projectRun], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{"id":"d4000000-0000-4000-8000-000000000004","eventType":"orchestration.status_changed","actorKind":"system","fromStatus":"queued","toStatus":"running","summary":"Project run started","occurredAt":"2026-12-29T10:01:00.000Z"}], rowCount: 1 });
    const response = await GET(makeRequest(), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({ projectRun });
    expect(mocks.withAuthenticatedWorkspaceTransaction).toHaveBeenCalledWith(
      { userSubject, tenantId, workspaceId }, expect.any(Function),
    );
    expect(mocks.query.mock.calls[0][0]).toContain("orchestration.tenant_id = $1::uuid");
    expect(mocks.query.mock.calls[0][0]).toContain("orchestration.workspace_id = $2::uuid");
    expect(mocks.query.mock.calls[0][0]).toContain("orchestration.id = $3::uuid");
    expect(mocks.query.mock.calls[0][0]).toContain("project_name IS NOT NULL");
    expect(mocks.query.mock.calls[0][1]).toEqual([tenantId, workspaceId, orchestrationId]);
    expect(mocks.query.mock.calls[1][0]).toContain("FROM app.agent_orchestration_activity_events");
    expect(mocks.query.mock.calls[1][0]).toContain("LIMIT 50");
    expect(mocks.query.mock.calls[1][1]).toEqual([tenantId, workspaceId, orchestrationId]);
  });

  it("requires the project-read OAuth scope for external OAuth clients", async () => {
    mocks.authenticateNeonUser.mockResolvedValue({
      userSubject,
      oauthClientId: "approved-nova-client",
      oauthScopes: ["openid", "offline_access"],
    });
    const denied = await GET(makeRequest(), context);
    expect(denied.status).toBe(403);
    expect(mocks.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();

    mocks.authenticateNeonUser.mockResolvedValue({
      userSubject,
      oauthClientId: "approved-nova-client",
      oauthScopes: ["openid", APPRENTICE_OAUTH_TOOL_SCOPES.projectRead],
    });
    mocks.query.mockResolvedValueOnce({ rows: [projectRun], rowCount: 1 })
      .mockResolvedValueOnce({ rows: projectRun.activityEvents, rowCount: 1 });
    expect((await GET(makeRequest(), context)).status).toBe(200);
  });

  it("rejects malformed run-level activity records", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [projectRun], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: "bad", eventType: "orchestration.created", actorKind: "worker", fromStatus: null, toStatus: "queued", summary: "Created", occurredAt: "not-a-date" }], rowCount: 1 });
    expect((await GET(makeRequest(), context)).status).toBe(503);
  });

  it("returns not found for an orchestration that is not a durable project run", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const response = await GET(makeRequest(), context);
    expect(response.status).toBe(404);
  });

  it("rejects unauthenticated and cross-origin cookie requests before database access", async () => {
    mocks.authenticateNeonUser.mockResolvedValue(null);
    expect((await GET(makeRequest(), context)).status).toBe(401);
    expect(mocks.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();

    vi.clearAllMocks();
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject });
    const response = await GET(makeRequest({ authorization: "", origin: "https://attacker.example" }), context);
    expect(response.status).toBe(403);
    expect(mocks.authenticateNeonUser).not.toHaveBeenCalled();
  });

  it("hides project-run existence outside active workspace membership", async () => {
    mocks.withAuthenticatedWorkspaceTransaction.mockRejectedValue(new mocks.WorkspaceAccessError());
    expect((await GET(makeRequest(), context)).status).toBe(404);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("rejects malformed identifiers and invalid database records", async () => {
    expect((await GET(makeRequest(), { params: Promise.resolve({ workspaceId: "bad", orchestrationId }) })).status).toBe(400);
    expect(mocks.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();

    mocks.query.mockResolvedValueOnce({ rows: [{ ...projectRun, maxConcurrency: 99 }], rowCount: 1 });
    expect((await GET(makeRequest(), context)).status).toBe(503);
  });
});

describe("POST durable project-run cancellation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject });
    mocks.cancelProjectRun.mockResolvedValue({ kind: "cancelled", cancelledTaskCount: 2 });
    mocks.createDurableOrchestrationStore.mockImplementation((runner: (work: (client: unknown) => Promise<unknown>) => Promise<unknown>) => ({
      cancelProjectRun: async (input: unknown) => {
        await runner(async (_client: unknown) => undefined);
        return mocks.cancelProjectRun(input);
      },
    }));
    mocks.withAuthenticatedWorkspaceTransaction.mockImplementation(async (_scope: unknown, work: (client: unknown, access: unknown) => Promise<unknown>) =>
      work({ query: mocks.query }, { tenantId, workspaceId, userSubject, role: "member", status: "active" }),
    );
  });
  function cancelRequest(body: unknown = { action: "cancel" }, headers: Record<string, string> = {}) {
    return new Request(`${origin}/api/workspaces/${workspaceId}/orchestrations/${orchestrationId}`, {
      method: "POST",
      headers: { authorization: "Bearer native-token", "x-engineering-director-tenant": tenantId, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  }
  it("cancels the exact authenticated workspace run", async () => {
    const response = await POST(cancelRequest(), context);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "cancelled", cancelledTaskCount: 2 });
    expect(mocks.cancelProjectRun).toHaveBeenCalledWith({ orchestrationId, tenantId, workspaceId, userSubject });
    expect(mocks.withAuthenticatedWorkspaceTransaction).toHaveBeenCalledWith({ userSubject, tenantId, workspaceId }, expect.any(Function));
  });
  it("rejects missing auth, cross-origin requests, and non-JSON bodies", async () => {
    mocks.authenticateNeonUser.mockResolvedValue(null);
    expect((await POST(cancelRequest(), context)).status).toBe(401);
    mocks.authenticateNeonUser.mockResolvedValue({ userSubject });
    expect((await POST(cancelRequest({}, { authorization: "", origin: "https://attacker.example" }), context)).status).toBe(403);
    expect((await POST(cancelRequest({}, { "content-type": "text/plain" }), context)).status).toBe(415);
    expect(mocks.cancelProjectRun).not.toHaveBeenCalled();
  });
  it("requires a separate project-control OAuth scope before cancellation", async () => {
    mocks.authenticateNeonUser.mockResolvedValue({
      userSubject,
      oauthClientId: "approved-nova-client",
      oauthScopes: [APPRENTICE_OAUTH_TOOL_SCOPES.projectRead],
    });
    expect((await POST(cancelRequest(), context)).status).toBe(403);
    expect(mocks.cancelProjectRun).not.toHaveBeenCalled();

    mocks.authenticateNeonUser.mockResolvedValue({
      userSubject,
      oauthClientId: "approved-nova-client",
      oauthScopes: [APPRENTICE_OAUTH_TOOL_SCOPES.projectControl],
    });
    expect((await POST(cancelRequest(), context)).status).toBe(200);
  });
  it("requires an explicit tenant selection before invoking the project store", async () => {
    const response = await POST(cancelRequest({ action: "cancel" }, { "x-engineering-director-tenant": "" }), context);
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: "tenant_selection_required" });
    expect(mocks.createDurableOrchestrationStore).not.toHaveBeenCalled();
  });
  it("rejects unsupported actions and malformed identifiers", async () => {
    expect((await POST(cancelRequest({ action: "pause" }), context)).status).toBe(400);
    expect((await POST(cancelRequest(), { params: Promise.resolve({ workspaceId, orchestrationId: "bad" }) })).status).toBe(400);
    expect(mocks.cancelProjectRun).not.toHaveBeenCalled();
  });
  it("maps missing, terminal, and viewer-denied runs", async () => {
    mocks.cancelProjectRun.mockResolvedValueOnce({ kind: "not-found" });
    expect((await POST(cancelRequest(), context)).status).toBe(404);
    mocks.cancelProjectRun.mockResolvedValueOnce({ kind: "already-terminal", status: "succeeded" });
    expect((await POST(cancelRequest(), context)).status).toBe(409);
    mocks.cancelProjectRun.mockRejectedValueOnce(new Error("Viewer membership cannot modify orchestration."));
    expect((await POST(cancelRequest(), context)).status).toBe(403);
  });
});