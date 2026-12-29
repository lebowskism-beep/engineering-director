import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  grantState: { value: null as unknown },
  requireTenantCaller: vi.fn(),
  withAuthenticatedTenantTransaction: vi.fn(),
  createWorkspaceForUser: vi.fn(),
}));

vi.mock("eve/context", () => ({
  defineState: (_key: string, initial: () => unknown) => ({
    get: () => mocks.grantState.value ?? initial(),
    update: (updater: (current: unknown) => unknown) => {
      mocks.grantState.value = updater(mocks.grantState.value ?? initial());
    },
  }),
}));
vi.mock("eve/tools", () => ({
  defineTool: (definition: unknown) => definition,
}));
vi.mock("../../src/auth/tenant-caller.js", () => ({
  requireTenantCaller: mocks.requireTenantCaller,
}));
vi.mock("../../src/db/tenant-transaction.js", () => ({
  withAuthenticatedTenantTransaction: mocks.withAuthenticatedTenantTransaction,
}));
vi.mock("../../src/db/workspace-provisioning.js", () => ({
  createWorkspaceForUser: mocks.createWorkspaceForUser,
}));

import createWorkspaceTool from "./create_workspace.js";

const definition = createWorkspaceTool as unknown as {
  execute(input: { repository: string }, context: unknown): Promise<Record<string, unknown>>;
};

function context(message: string) {
  return {
    session: { id: "eve-session-create-workspace" },
    messages: [{ role: "user", content: message }],
  };
}

describe("create_workspace authorization boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.grantState.value = null;
    mocks.requireTenantCaller.mockReturnValue({
      tenantId: "tenant-1",
      userSubject: "verified-user-1",
    });
    mocks.createWorkspaceForUser.mockResolvedValue({
      status: "active",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      repositoryUrl: "https://github.com/owner/repo",
      created: true,
    });
    mocks.withAuthenticatedTenantTransaction.mockImplementation(
      async (_scope: unknown, work: (client: unknown) => unknown) => work({}),
    );
  });

  it("blocks an idea or exploratory conversation before opening a database transaction", async () => {
    await expect(definition.execute(
      { repository: "owner/repo" },
      context("I have an idea for a website"),
    )).rejects.toThrow(/explicit build request/);

    expect(mocks.withAuthenticatedTenantTransaction).not.toHaveBeenCalled();
    expect(mocks.createWorkspaceForUser).not.toHaveBeenCalled();
  });

  it("provisions a workspace for an explicit build request", async () => {
    const result = await definition.execute(
      { repository: "owner/repo" },
      context("Build me a website"),
    );

    expect(mocks.withAuthenticatedTenantTransaction).toHaveBeenCalledOnce();
    expect(mocks.createWorkspaceForUser).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tenantId: "tenant-1",
        userSubject: "verified-user-1",
        repository: "owner/repo",
      }),
    );
    expect(result).toMatchObject({
      status: "active",
      workspaceId: "workspace-1",
      created: true,
    });
  });
});
