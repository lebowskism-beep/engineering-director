import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => {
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
  const query = vi.fn(async () => ({
    rows: [{ revision: "5", activeOperationId: null as string | null, leaseValid: null as boolean | null }],
    rowCount: 1,
  }));
  const client = { query, release: vi.fn() };
  const withAuthenticatedWorkspaceTransaction = vi.fn(async (
    _scope: unknown,
    work: (dbClient: typeof client, access: { status: string; role: string }) => Promise<unknown>,
  ) => work(client, { status: "active", role: "member" }));
  const findRegisteredAgentSession = vi.fn(async () => ({ id: sessionDbId }));
  const getWorkspaceDatabaseRevision = vi.fn(async () => 5);
  const getWorkspaceDatabaseRevisionState = vi.fn(async () => ({
    revision: 5, stable: true, leaseValid: null, repositoryCommit: null, repository: "acme/engineering-director",
  }));
  const requireWorkspaceCaller = vi.fn(() => caller);
  const withDatabaseTransaction = vi.fn(async (work: (dbClient: typeof client) => Promise<unknown>) => work(client));
  return {
    tenantId, workspaceId, userSubject, sessionDbId, caller,
    query, client, withAuthenticatedWorkspaceTransaction, findRegisteredAgentSession,
    getWorkspaceDatabaseRevision, getWorkspaceDatabaseRevisionState,
    requireWorkspaceCaller,
  };
});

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
  claimOperation: vi.fn(),
  completeOperation: vi.fn(),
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
        mock.findRegisteredAgentSession.mockResolvedValue({ id: mock.sessionDbId });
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
