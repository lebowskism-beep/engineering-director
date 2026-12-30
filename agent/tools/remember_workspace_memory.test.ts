import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireWorkspaceCaller: vi.fn(),
  withAuthenticatedWorkspaceTransaction: vi.fn(),
  append: vi.fn(),
  createProjectMemoryStore: vi.fn(),
}));

vi.mock("eve/tools", () => ({ defineTool: (definition: unknown) => definition }));
vi.mock("../../src/auth/tenant-caller.js", () => ({ requireWorkspaceCaller: mocks.requireWorkspaceCaller }));
vi.mock("../../src/db/workspace-transaction.js", () => ({
  withAuthenticatedWorkspaceTransaction: mocks.withAuthenticatedWorkspaceTransaction,
}));
vi.mock("../../src/intelligence/project-memory-store.js", () => ({
  createProjectMemoryStore: mocks.createProjectMemoryStore,
}));

import rememberWorkspaceMemoryTool from "./remember_workspace_memory.js";

const caller = {
  tenantId: "10000000-0000-4000-8000-000000000001",
  workspaceId: "20000000-0000-4000-8000-000000000002",
  userSubject: "verified-user-subject",
};
const definition = rememberWorkspaceMemoryTool as unknown as {
  approval: {
    request(input: { toolInput: unknown }): unknown;
    prompt(input: { input: { category: string; content: string } }): string;
  };
  execute(input: { content: string; category: string; sourceRevision?: string }, context: unknown): Promise<Record<string, unknown>>;
};
const input = {
  category: "user_constraint",
  content: "Keep pull request 44 in draft until explicitly authorized.",
};

describe("remember_workspace_memory", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireWorkspaceCaller.mockReturnValue(caller);
    mocks.append.mockImplementation(async ({ record }) => record);
    mocks.createProjectMemoryStore.mockReturnValue({ append: mocks.append });
    mocks.withAuthenticatedWorkspaceTransaction.mockImplementation(
      async (_scope: unknown, work: (client: unknown) => unknown) => work({ query: vi.fn() }),
    );
  });

  it("requires approval and describes the exact memory being saved", () => {
    expect(definition.approval.request({ toolInput: input })).toBe("user-approval");
    expect(definition.approval.prompt({ input })).toContain(input.content);
    expect(definition.approval.prompt({ input })).toContain("Category: user_constraint");
  });

  it("writes only to the authenticated workspace and records an approval fingerprint", async () => {
    const result = await definition.execute(input, { session: { id: "eve-session-123" } });
    const appendInput = mocks.append.mock.calls[0][0];

    expect(mocks.withAuthenticatedWorkspaceTransaction).toHaveBeenCalledWith(
      {
        userSubject: caller.userSubject,
        tenantId: caller.tenantId,
        workspaceId: caller.workspaceId,
      },
      expect.any(Function),
    );
    expect(appendInput).toMatchObject({
      tenantId: caller.tenantId,
      workspaceId: caller.workspaceId,
      userSubject: caller.userSubject,
      record: {
        tenantId: caller.tenantId,
        projectId: caller.workspaceId,
        kind: "user_constraint",
        content: input.content,
        evidenceKind: "explicit_user",
        sensitivity: "project_confidential",
        status: "active",
      },
    });
    expect(appendInput.record.sourceId).toMatch(/^eve-session:eve-session-123:approved-memory:[a-f0-9]{64}$/);
    expect(appendInput.record.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    await definition.execute(input, { session: { id: "eve-session-123" } });
    expect(mocks.append.mock.calls[1][0].record.id).toBe(appendInput.record.id);
    expect(mocks.append.mock.calls[1][0].record.sourceId).toBe(appendInput.record.sourceId);
    expect(result).toMatchObject({
      status: "saved",
      category: "user_constraint",
      scope: "current_authenticated_workspace",
    });
  });

  it("keeps hypotheses inferred and rejects missing session provenance", async () => {
    await definition.execute({ category: "hypothesis", content: "The cache may be stale." }, { session: { id: "eve-session-123" } });
    expect(mocks.append.mock.calls[0][0].record.evidenceKind).toBe("inferred");

    await expect(definition.execute(input, { session: {} })).rejects.toThrow(
      "A stable Eve session identifier is required for memory provenance.",
    );
  });

  it("does not write when authenticated workspace resolution fails", async () => {
    mocks.requireWorkspaceCaller.mockImplementationOnce(() => { throw new Error("not authenticated"); });
    await expect(definition.execute(input, { session: { id: "eve-session-123" } })).rejects.toThrow("not authenticated");
    expect(mocks.append).not.toHaveBeenCalled();
  });
});
