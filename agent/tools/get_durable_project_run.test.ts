import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireWorkspaceCaller: vi.fn(),
  withAuthenticatedWorkspaceTransaction: vi.fn(),
  createDurableOrchestrationStore: vi.fn(),
  getProjectRun: vi.fn(),
  resolveAgentModelRoutingMode: vi.fn(),
  requireOAuthToolScopesIfExternalClient: vi.fn(),
}));

vi.mock("eve/tools", () => ({ defineTool: (definition: unknown) => definition }));
vi.mock("../../src/auth/tenant-caller.js", () => ({ requireWorkspaceCaller: mocks.requireWorkspaceCaller }));
vi.mock("../../src/auth/oauth-tool-scopes.js", () => ({ APPRENTICE_OAUTH_TOOL_SCOPES: { projectRead: "apprentice:project.read" }, requireOAuthToolScopesIfExternalClient: mocks.requireOAuthToolScopesIfExternalClient }));
vi.mock("../../src/db/workspace-transaction.js", () => ({
  withAuthenticatedWorkspaceTransaction: mocks.withAuthenticatedWorkspaceTransaction,
}));
vi.mock("../../src/orchestration/durable-orchestration-store.js", () => ({
  createDurableOrchestrationStore: mocks.createDurableOrchestrationStore,
}));
vi.mock("../lib/direct-models.js", () => ({
  resolveAgentModelRoutingMode: mocks.resolveAgentModelRoutingMode,
}));

import getDurableProjectRunTool from "./get_durable_project_run.js";

const caller = {
  tenantId: "10000000-0000-4000-8000-000000000001",
  workspaceId: "20000000-0000-4000-8000-000000000002",
  userSubject: "verified-user-subject",
};
const orchestrationId = "30000000-0000-4000-8000-000000000003";
const record = {
  id: orchestrationId,
  tenantId: caller.tenantId,
  workspaceId: caller.workspaceId,
  projectName: "Apprentice Control Center",
  objective: "Deliver a verified project dashboard",
  brief: { objective: "Deliver a verified project dashboard" },
  planSnapshot: { phases: [{ name: "Project API" }] },
  acceptanceCriteria: ["Tenant scoped", "Read-only viewers supported"],
  requestKey: "request-123",
  sourceRevision: "abc123",
  planVersion: "plan-v1",
  status: "running",
  maxConcurrency: 3,
  taskCounts: { queued: 2, running: 1 },
  createdAt: "2026-12-29T10:00:00.000Z",
  updatedAt: "2026-12-29T10:05:00.000Z",
  startedAt: "2026-12-29T10:01:00.000Z",
  completedAt: null,
};
const definition = getDurableProjectRunTool as unknown as {
  execute(input: { orchestrationId: string }, context: unknown): Promise<Record<string, unknown>>;
};

describe("get_durable_project_run", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveAgentModelRoutingMode.mockReturnValue("local");
    mocks.requireWorkspaceCaller.mockReturnValue(caller);
    mocks.requireOAuthToolScopesIfExternalClient.mockReturnValue(null);
    mocks.getProjectRun.mockResolvedValue(record);
    mocks.createDurableOrchestrationStore.mockReturnValue({ getProjectRun: mocks.getProjectRun });
    mocks.withAuthenticatedWorkspaceTransaction.mockImplementation(
      async (_scope: unknown, work: (client: unknown) => unknown) => work({ query: vi.fn() }),
    );
  });

  it("reads the exact project run using only authenticated tenant and workspace scope", async () => {
    const result = await definition.execute({ orchestrationId }, { session: { id: "eve-session-123" } });
    expect(mocks.requireOAuthToolScopesIfExternalClient).toHaveBeenCalledWith(expect.anything(), "apprentice:project.read");\n    expect(mocks.withAuthenticatedWorkspaceTransaction).toHaveBeenCalledWith(
      {
        userSubject: caller.userSubject,
        tenantId: caller.tenantId,
        workspaceId: caller.workspaceId,
      },
      expect.any(Function),
    );
    expect(mocks.getProjectRun).toHaveBeenCalledWith({
      orchestrationId,
      tenantId: caller.tenantId,
      workspaceId: caller.workspaceId,
      userSubject: caller.userSubject,
    });
    expect(result).toMatchObject({
      found: true,
      scope: "current_authenticated_workspace",
      projectRun: {
        id: orchestrationId,
        projectName: record.projectName,
        planSnapshot: record.planSnapshot,
        acceptanceCriteria: record.acceptanceCriteria,
        taskCounts: record.taskCounts,
      },
    });
  });


  it("blocks an external OAuth client without project-read permission", async () => {\n    mocks.requireOAuthToolScopesIfExternalClient.mockImplementation(() => { throw new Error("oauth_scope_missing"); });\n    await expect(definition.execute({ orchestrationId }, { session: { auth: { current: { attributes: { oauthClientId: "nova" } } } } })).rejects.toThrow("oauth_scope_missing");\n    expect(mocks.getProjectRun).not.toHaveBeenCalled();\n  });\n\n  it("does not disclose project-confidential records through a hosted or unknown model route", async () => {
    mocks.resolveAgentModelRoutingMode.mockReturnValue("hosted");
    const result = await definition.execute({ orchestrationId }, { session: { id: "eve-session-123" } });
    expect(result).toMatchObject({
      found: false,
      available: false,
      reason: "project_confidential_requires_local_route",
    });
    expect(mocks.requireWorkspaceCaller).not.toHaveBeenCalled();
    expect(mocks.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();
    expect(mocks.getProjectRun).not.toHaveBeenCalled();
  });

  it("does not reveal a project run that is absent from the current workspace", async () => {
    mocks.getProjectRun.mockResolvedValue(null);
    const result = await definition.execute({ orchestrationId }, { session: { id: "eve-session-123" } });
    expect(result).toMatchObject({
      found: false,
      orchestrationId,
      scope: "current_authenticated_workspace",
    });
    expect(result).not.toHaveProperty("projectRun");
  });

  it("derives identity from the authenticated context instead of accepting caller-supplied scope", async () => {
    await definition.execute({ orchestrationId }, {
      tenantId: "attacker-tenant",
      workspaceId: "attacker-workspace",
      userSubject: "attacker",
    });
    expect(mocks.getProjectRun).toHaveBeenCalledWith({
      orchestrationId,
      tenantId: caller.tenantId,
      workspaceId: caller.workspaceId,
      userSubject: caller.userSubject,
    });
  });
});
