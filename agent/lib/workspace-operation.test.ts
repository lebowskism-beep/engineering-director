import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => {
  const buildGrantState = { value: null as unknown };
  const tenantId = "10000000-0000-4000-8000-000000000001";
  const workspaceId = "20000000-0000-4000-8000-000000000002";
  const userSubject = "neon-user-subject-123";
  const sessionDbId = "30000000-0000-4000-8000-000000000003";
  const caller = {
    tenantId,
    workspaceId,
    userSubject,
    tenantRole: "member",
    principalId: `${tenantId}:${userSubject}`,
  };
  const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({
    rows: [{ revision: "5", activeOperationId: null as string | null, leaseValid: null as boolean | null }],
    rowCount: 1,
  }));
  const client = { query, release: vi.fn() };
  const withAuthenticatedWorkspaceTransaction = vi.fn(async (
    _scope: unknown,
    work: (dbClient: typeof client, access: { status: string; role: string }) => Promise<unknown>,
  ) => work(client, { status: "active", role: "member" }));
  const findRegisteredAgentSession = vi.fn(async () => ({ id: sessionDbId }));
  const claimOperation = vi.fn(async () => ({ status: "claimed" as const, operationId: "operation-self-repair", fencingToken: "fence-self-repair" }));
  const completeOperation = vi.fn(async (_client: unknown, input: { outcome: "succeeded" | "failed" | "cancelled" }) => ({
    status: "completed" as const,
    operationId: "operation-self-repair",
    terminalStatus: input.outcome,
  }));
  const getWorkspaceDatabaseRevision = vi.fn(async () => 5);
  const getWorkspaceDatabaseRevisionState = vi.fn(async () => ({
    revision: 5, stable: true, leaseValid: null, repositoryCommit: null, repository: "acme/engineering-director",
  }));
  const requireWorkspaceCaller = vi.fn(() => caller);
  return {
    tenantId, workspaceId, userSubject, sessionDbId, caller, buildGrantState,
    query, client, withAuthenticatedWorkspaceTransaction, findRegisteredAgentSession,
    getWorkspaceDatabaseRevision, getWorkspaceDatabaseRevisionState,
    claimOperation, completeOperation, requireWorkspaceCaller,
  };
});

vi.mock("eve/context", () => ({
  defineState: (_key: string, initial: () => unknown) => ({
    get: () => mock.buildGrantState.value ?? initial(),
    update: (updater: (current: unknown) => unknown) => {
      mock.buildGrantState.value = updater(mock.buildGrantState.value ?? initial());
    },
  }),
}));
vi.mock("../../src/auth/tenant-caller.js", () => ({
  requireWorkspaceCaller: mock.requireWorkspaceCaller,
}));
vi.mock("../../src/db/agent-sessions.js", () => ({
  findRegisteredAgentSession: mock.findRegisteredAgentSession,
}));
vi.mock("../../src/db/workspaces.js", () => ({
  getWorkspaceDatabaseRevision: mock.getWorkspaceDatabaseRevision,
  getWorkspaceDatabaseRevisionState: mock.getWorkspaceDatabaseRevisionState,
}));
vi.mock("../../src/db/operations.js", () => ({
  claimOperation: mock.claimOperation,
  completeOperation: mock.completeOperation,
  renewOperationLease: vi.fn(),
}));
vi.mock("../../src/db/workspace-transaction.js", () => ({
  withAuthenticatedWorkspaceTransaction: mock.withAuthenticatedWorkspaceTransaction,
}));

import {
  beginWorkspaceOperation,
  getCallerWorkspaceDatabaseRevision,
  getCallerWorkspaceDatabaseRevisionState,
  withWorkspaceSnapshotLock,
  requireCallerWorkspaceRepository,
} from "./workspace-operation.js";

const ctx = { session: { id: "eve-session-abc" } } as never;

describe("workspace snapshot coordination", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mock.requireWorkspaceCaller.mockReturnValue(mock.caller);
    mock.buildGrantState.value = null;
    mock.findRegisteredAgentSession.mockResolvedValue({ id: mock.sessionDbId });
    mock.claimOperation.mockResolvedValue({ status: "claimed", operationId: "operation-self-repair", fencingToken: "fence-self-repair" });
    mock.completeOperation.mockImplementation(async (_client, input) => ({
      status: "completed",
      operationId: "operation-self-repair",
      terminalStatus: input.outcome,
    }));
    mock.query.mockResolvedValue({
      rows: [{ revision: "5", activeOperationId: null as string | null, leaseValid: null as boolean | null }],
      rowCount: 1,
    });
  });

  it("blocks viewers from claiming any workspace mutation before database access", async () => {
    mock.requireWorkspaceCaller.mockReturnValue({
      ...mock.caller,
      tenantRole: "viewer",
    });
    await expect(
      beginWorkspaceOperation(
        { session: { id: "eve-session-abc" }, callId: "call-viewer-write" } as never,
        "write_workspace_file",
        { path: "README.md" },
      ),
    ).rejects.toThrow("write access");
    expect(mock.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();
  });


  it("denies a conversational file write before opening a workspace database transaction", async () => {
    await expect(beginWorkspaceOperation(
      {
        session: { id: "eve-session-abc" },
        callId: "call-conversation-write",
        messages: [{ role: "user", content: "I have an idea for a website" }],
      } as never,
      "write_workspace_file",
      { path: "README.md" },
    )).rejects.toThrow("explicit build request");
    expect(mock.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();
    expect(mock.buildGrantState.value).toBeNull();
  });

  it("allows a concrete current user defect report to claim a bounded workspace repair write", async () => {
    const operation = await beginWorkspaceOperation(
      {
        session: { id: "eve-session-abc" },
        callId: "call-reported-defect-repair",
        messages: [{ role: "user", content: "Your chat history disappears after refresh." }],
      } as never,
      "write_workspace_file",
      { path: "src/chat/history.ts", content: "repair" },
    );

    expect(operation).toMatchObject({ status: "claimed", operationId: "operation-self-repair" });
    expect(mock.withAuthenticatedWorkspaceTransaction).toHaveBeenCalled();
    expect(mock.claimOperation).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      tenantId: mock.tenantId, workspaceId: mock.workspaceId, userSubject: mock.userSubject,
      kind: "write_workspace_file",
    }));
    expect(mock.query).toHaveBeenCalledWith(
      expect.stringContaining("workspace.self_repair_write_authorized"),
      expect.arrayContaining([
        mock.tenantId,
        mock.userSubject,
        mock.sessionDbId,
        mock.workspaceId,
        "operation-self-repair",
      ]),
    );
    expect(mock.buildGrantState.value).toMatchObject({
      actorId: mock.tenantId + ":" + mock.userSubject,
      resourceScope: "workspace:" + mock.workspaceId,
      actions: ["modify_workspace_files", "run_tests"],
    });
  });

  it("audits successful completion of an authorized self-repair write", async () => {
    const operation = await beginWorkspaceOperation(
      {
        session: { id: "eve-session-abc" },
        callId: "call-repair-complete",
        messages: [{ role: "user", content: "Your chat history disappears after refresh." }],
      } as never,
      "write_workspace_file",
      { path: "src/chat/history.ts", content: "repair" },
    );
    if (operation.status !== "claimed") throw new Error("Expected a claimed workspace operation.");

    await operation.complete({ verified: true });

    expect(mock.completeOperation).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      outcome: "succeeded",
    }));
    expect(mock.query).toHaveBeenCalledWith(
      expect.stringContaining("workspace.self_repair_write_completed"),
      expect.arrayContaining([
        mock.tenantId, mock.userSubject, mock.sessionDbId, mock.workspaceId,
        "operation-self-repair",
      ]),
    );
  });

  it("audits failed completion of an authorized self-repair write", async () => {
    const operation = await beginWorkspaceOperation(
      {
        session: { id: "eve-session-abc" },
        callId: "call-repair-fail",
        messages: [{ role: "user", content: "Your chat history disappears after refresh." }],
      } as never,
      "write_workspace_file",
      { path: "src/chat/history.ts", content: "repair" },
    );
    if (operation.status !== "claimed") throw new Error("Expected a claimed workspace operation.");

    await operation.fail("regression_test_failed");

    expect(mock.completeOperation).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      outcome: "failed",
      errorCode: "regression_test_failed",
    }));
    expect(mock.query).toHaveBeenCalledWith(
      expect.stringContaining("workspace.self_repair_write_failed"),
      expect.arrayContaining([
        mock.tenantId, mock.userSubject, mock.sessionDbId, mock.workspaceId,
        "operation-self-repair",
      ]),
    );
  });

  it("fails closed when workspace write context has no user conversation history", async () => {
    await expect(beginWorkspaceOperation(
      {
        session: { id: "eve-session-abc" },
        callId: "call-no-history",
      } as never,
      "write_workspace_file",
      { path: "README.md" },
    )).rejects.toThrow("conversation history is unavailable");
    expect(mock.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();
  });

  it("holds a shared workspace-row lock while the immutable snapshot is collected", async () => {
    const collect = vi.fn(async () => ["snapshot"]);
    await expect(withWorkspaceSnapshotLock(ctx, 5, collect)).resolves.toEqual(["snapshot"]);
    expect(mock.withAuthenticatedWorkspaceTransaction).toHaveBeenCalledWith(
      { userSubject: mock.userSubject, tenantId: mock.tenantId, workspaceId: mock.workspaceId },
      expect.any(Function),
      { statementTimeoutMs: 10_000, lockTimeoutMs: 5_000 },
    );
    expect(mock.query).toHaveBeenCalledWith(
      expect.stringContaining("FROM app.workspaces"),
      [mock.tenantId, mock.workspaceId],
    );
    expect(mock.query.mock.calls[0]?.[0]).toContain("FOR SHARE");
    expect(mock.findRegisteredAgentSession).toHaveBeenCalledWith(
      expect.anything(),
      {
        tenantId: mock.tenantId,
        workspaceId: mock.workspaceId,
        userSubject: mock.userSubject,
        eveSessionId: "eve-session-abc",
      },
    );
    expect(collect).toHaveBeenCalledOnce();
  });

  it("rejects a stale durable revision before reading workspace files", async () => {
    mock.query.mockResolvedValue({
      rows: [{ revision: "6", activeOperationId: null, leaseValid: null }],
      rowCount: 1,
    });
    const collect = vi.fn();
    await expect(withWorkspaceSnapshotLock(ctx, 5, collect)).rejects.toThrow("changed after approval");
    expect(collect).not.toHaveBeenCalled();
  });

  it("blocks snapshots while a workspace write lease is active or expired", async () => {
    mock.query.mockResolvedValue({
      rows: [{ revision: "5", activeOperationId: "operation-123", leaseValid: true }],
      rowCount: 1,
    });
    await expect(withWorkspaceSnapshotLock(ctx, 5, async () => undefined)).rejects.toThrow("Another workspace operation is active");

    mock.query.mockResolvedValue({
      rows: [{ revision: "5", activeOperationId: "operation-123", leaseValid: false }],
      rowCount: 1,
    });
    await expect(withWorkspaceSnapshotLock(ctx, 5, async () => undefined)).rejects.toThrow("lease expired");
  });

  it("prevents viewers from running project code", async () => {
    mock.requireWorkspaceCaller.mockReturnValue({
      ...mock.caller,
      tenantRole: "viewer",
    });
    await expect(withWorkspaceSnapshotLock(ctx, 5, async () => undefined)).rejects.toThrow("write access");
    expect(mock.withAuthenticatedWorkspaceTransaction).not.toHaveBeenCalled();
  });

  it("binds read tools to the caller's selected durable workspace repository", async () => {
    await expect(requireCallerWorkspaceRepository(ctx, "acme/engineering-director")).resolves.toBeUndefined();
    await expect(requireCallerWorkspaceRepository(ctx, "other/private-repo")).rejects.toThrow("does not match");
    expect(mock.getWorkspaceDatabaseRevisionState).toHaveBeenCalledTimes(2);
  });

  it("returns the durable workspace revision for the verified caller", async () => {
    await expect(getCallerWorkspaceDatabaseRevision(ctx)).resolves.toBe(5);
    expect(mock.getWorkspaceDatabaseRevision).toHaveBeenCalledWith(
      expect.anything(),
      mock.tenantId,
      mock.workspaceId,
      mock.userSubject,
    );
  });
});

describe("getCallerWorkspaceDatabaseRevisionState", () => {
  it("returns durable revision and lock state for the verified caller", async () => {
    await expect(getCallerWorkspaceDatabaseRevisionState(ctx)).resolves.toEqual({
      revision: 5, stable: true, leaseValid: null, repositoryCommit: null, repository: "acme/engineering-director",
    });
    expect(mock.getWorkspaceDatabaseRevisionState).toHaveBeenCalledWith(
      expect.anything(),
      mock.tenantId,
      mock.workspaceId,
      mock.userSubject,
    );
  });
});
