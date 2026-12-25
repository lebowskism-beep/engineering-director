import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireWorkspaceCaller: vi.fn(),
  withAuthenticatedWorkspaceTransaction: vi.fn(),
  registerAgentSession: vi.fn(),
}));

vi.mock("eve/tools", () => ({
  defineTool: (definition: unknown) => definition,
}));
vi.mock("../../src/auth/tenant-caller.js", () => ({
  requireWorkspaceCaller: mocks.requireWorkspaceCaller,
}));
vi.mock("../../src/db/workspace-transaction.js", () => ({
  withAuthenticatedWorkspaceTransaction: mocks.withAuthenticatedWorkspaceTransaction,
}));
vi.mock("../../src/db/agent-sessions.js", () => ({
  registerAgentSession: mocks.registerAgentSession,
}));

import registerCurrentSessionTool from "./register_current_session.js";

const caller = {
  tenantId: "10000000-0000-4000-8000-000000000001",
  workspaceId: "20000000-0000-4000-8000-000000000002",
  userSubject: "verified-user-subject",
  principalId: "10000000-0000-4000-8000-000000000001:verified-user-subject",
};

const definition = registerCurrentSessionTool as unknown as {
  execute(input: Record<string, never>, context: unknown): Promise<Record<string, unknown>>;
};

function context() {
  return { session: { id: "eve-session-123" } };
}

describe("register_current_session", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireWorkspaceCaller.mockReturnValue(caller);
    mocks.registerAgentSession.mockResolvedValue({
      id: "30000000-0000-4000-8000-000000000003",
      workspaceId: caller.workspaceId,
      created: true,
    });
    mocks.withAuthenticatedWorkspaceTransaction.mockImplementation(
      async (_scope: unknown, work: (client: unknown) => unknown) => work({ query: vi.fn() }),
    );
  });

  it("registers only after establishing a signed transaction for the verified workspace", async () => {
    const result = await definition.execute({}, context());

    expect(mocks.withAuthenticatedWorkspaceTransaction).toHaveBeenCalledWith(
      {
        userSubject: caller.userSubject,
        tenantId: caller.tenantId,
        workspaceId: caller.workspaceId,
      },
      expect.any(Function),
    );

    const callback = mocks.withAuthenticatedWorkspaceTransaction.mock.calls[0]?.[1];
    await callback({ query: vi.fn() });
    expect(mocks.registerAgentSession).toHaveBeenCalledWith(
      expect.any(Object),
      {
        tenantId: caller.tenantId,
        workspaceId: caller.workspaceId,
        userSubject: caller.userSubject,
        eveSessionId: "eve-session-123",
        tenantPrincipalId: caller.principalId,
      },
    );
    expect(result).toEqual({
      status: "registered",
      sessionRecordId: "30000000-0000-4000-8000-000000000003",
      workspaceId: caller.workspaceId,
      created: true,
    });
  });

  it("does not register a session when signed workspace authorization fails", async () => {
    mocks.withAuthenticatedWorkspaceTransaction.mockRejectedValueOnce(
      new Error("workspace membership verification failed"),
    );

    await expect(definition.execute({}, context()))
      .rejects.toThrow("workspace membership verification failed");
    expect(mocks.registerAgentSession).not.toHaveBeenCalled();
  });
});
