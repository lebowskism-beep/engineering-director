import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireWorkspaceCaller: vi.fn(),
  withAuthenticatedWorkspaceTransaction: vi.fn(),
  createDurableOrchestrationStore: vi.fn(),
  listProjectRuns: vi.fn(),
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

import listDurableProjectRunsTool from "./list_durable_project_runs.js";

const caller = {
  tenantId: "10000000-0000-4000-8000-000000000001",
  workspaceId: "20000000-0000-4000-8000-000000000002",
  userSubject: "verified-user-subject",
};
const projects = [{
  id: "30000000-0000-4000-8000-000000000003",
  projectName: "Apprentice Control Center",
  objective: "Deliver a verified project dashboard",
  status: "running",
  taskCounts: { queued: 2, running: 1 },
  createdAt: "2026-12-29T10:00:00.000Z",
  updatedAt: "2026-12-29T10:05:00.000Z",
  startedAt: "2026-12-29T10:01:00.000Z",
  completedAt: null,
}];
const definition = listDurableProjectRunsTool as unknown as {
  execute(input: { limit: number }, context: unknown): Promise<Record<string, unknown>>;
};

describe("list_durable_project_runs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveAgentModelRoutingMode.mockReturnValue("local");
    mocks.requireWorkspaceCaller.mockReturnValue(caller);
    mocks.requireOAuthToolScopesIfExternalClient.mockReturnValue(null);
    mocks.listProjectRuns.mockResolvedValue(projects);
    mocks.createDurableOrchestrationStore.mockReturnValue({ listProjectRuns: mocks.listProjectRuns });
    mocks.withAuthenticatedWorkspaceTransaction.mockImplementation(
      async (_scope: unknown, work: (client: unknown) => unknown) => work({ query: vi.fn() }),
    );
  });

  it("lists summaries using only the authenticated workspace scope", async () => {
    const result = await definition.execute({ limit: 10 }, { session: { id: "eve-session-123" } });
    expect(mocks.requireOAuthToolScopesIfExternalClient).toHaveBeenCalledWith(expect.anything(), "apprentice:project.read");
    expect(mocks.withAuthenticatedWorkspaceTransaction).toHaveBeenCalledWith({
      userSubject: caller.userSubject,
      tenantId: caller.tenantId,
      workspaceId: caller.workspaceId,
    }, expect.any(Function));
    expect(mocks.listProjectRuns).toHaveBeenCalledWith({
      tenantId: caller.tenantId,
      workspaceId: caller.workspaceId,
      userSubject: caller.userSubject,
      limit: 10,
    });
    expect(result).toMatchObject({
      available: true,
      scope: "current_authenticated_workspace",
      count: 1,
      projects,
    });
  });

  it("blocks an external OAuth client whose project-read scope is insufficient", async () => {\n    mocks.requireOAuthToolScopesIfExternalClient.mockImplementation(() => { throw new Error("oauth_scope_missing"); });\n    await expect(definition.execute({ limit: 10 }, { session: { id: "eve-session-123", auth: { current: { attributes: { oauthClientId: "nova" } } } } })).rejects.toThrow("oauth_scope_missing");\n    expect(mocks.listProjectRuns).not.toHaveBeenCalled();\n  });\n\n  it("does not read project-confidential data through hosted or unknown routes", async () => {
    mocks.resolveAgentModelRoutingMode.mockReturnValue("hosted");
    const result = await definition.execute({ limit: 10 }, { session: { id: "eve-session-123" } });
    expect(result).toMatchObject({
      available: false,
      reason: "project_confidential_requires_local_route",
    });
    expect(mocks.requireWorkspaceCaller).not.toHaveBeenCalled();
    expect(mocks.listProjectRuns).not.toHaveBeenCalled();
    expect(mocks.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();
  });

  it("does not accept tenant or workspace identifiers from model arguments", async () => {
    await definition.execute({ limit: 5 }, {
      tenantId: "attacker-tenant",
      workspaceId: "attacker-workspace",
      userSubject: "attacker",
    });
    expect(mocks.listProjectRuns).toHaveBeenCalledWith({
      tenantId: caller.tenantId,
      workspaceId: caller.workspaceId,
      userSubject: caller.userSubject,
      limit: 5,
    });
  });
});
