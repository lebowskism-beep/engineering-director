import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => {
  const tenantId = "10000000-0000-4000-8000-000000000001";
  const workspaceId = "20000000-0000-4000-8000-000000000002";
  const userSubject = "neon-user-subject-123";
  const repositoryUrl = "https://github.com/owner/repo";
  const sessionDbId = "30000000-0000-4000-8000-000000000003";
  const caller = {
    tenantId,
    workspaceId,
    userSubject,
    tenantRole: "member",
    principalId: `${tenantId}:${userSubject}`,
    repositoryUrl,
  };
  const query = vi.fn(async () => ({
    rows: [{ revision: "5", activeOperationId: null as string | null, leaseValid: null as boolean | null }],
    rowCount: 1,
  }));
  const client = { query, release: vi.fn() };
  const findWorkspaceAccess = vi.fn(async () => ({ status: "active", repositoryUrl }));
  const findRegisteredAgentSession = vi.fn(async () => ({ id: sessionDbId }));
  const getWorkspaceDatabaseRevision = vi.fn(async () => 5);
  const getWorkspaceDatabaseRevisionState = vi.fn(async () => ({
    revision: 5, stable: true, leaseValid: null,
  }));
  const requireWorkspaceRepository = vi.fn(() => caller);
  const withDatabaseTransaction = vi.fn(async (work: (dbClient: typeof client) => Promise<unknown>) => work(client));
  return {
    tenantId, workspaceId, userSubject, sessionDbId, caller,
    query, client, findWorkspaceAccess, findRegisteredAgentSession,
    getWorkspaceDatabaseRevision, getWorkspaceDatabaseRevisionState,
    requireWorkspaceRepository, withDatabaseTransaction,
  };
});

vi.mock("../../src/auth/tenant-caller.js", () => ({
  requireWorkspaceRepository: mock.requireWorkspaceRepository,
}));
vi.mock("../../src/db/agent-sessions.js", () => ({
  findRegisteredAgentSession: mock.findRegisteredAgentSession,
}));
vi.mock("../../src/db/workspaces.js", () => ({
  findWorkspaceAccess: mock.findWorkspaceAccess,
  getWorkspaceDatabaseRevision: mock.getWorkspaceDatabaseRevision,
  getWorkspaceDatabaseRevisionState: mock.getWorkspaceDatabaseRevisionState,
}));
vi.mock("../../src/db/operations.js", () => ({
  claimOperation: vi.fn(),
  completeOperation: vi.fn(),
  renewOperationLease: vi.fn(),
}));
vi.mock("../../src/db/transaction.js", () => ({
  withDatabaseTransaction: mock.withDatabaseTransaction,
}));

import {
  getCallerWorkspaceDatabaseRevision,
  getCallerWorkspaceDatabaseRevisionState,
  withWorkspaceSnapshotLock,
} from "./workspace-operation.js";

const ctx = { session: { id: "eve-session-abc" } } as never;

describe("workspace snapshot coordination", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mock.requireWorkspaceRepository.mockReturnValue(mock.caller);
    mock.findWorkspaceAccess.mockResolvedValue({ status: "active", repositoryUrl: mock.caller.repositoryUrl });
    mock.findRegisteredAgentSession.mockResolvedValue({ id: mock.sessionDbId });
    mock.query.mockResolvedValue({
      rows: [{ revision: "5", activeOperationId: null as string | null, leaseValid: null as boolean | null }],
      rowCount: 1,
    });
  });

  it("holds a shared workspace-row lock while the immutable snapshot is collected", async () => {
    const collect = vi.fn(async () => ["snapshot"]);
    await expect(withWorkspaceSnapshotLock(ctx, mock.caller.repositoryUrl, 5, collect)).resolves.toEqual(["snapshot"]);
    expect(mock.query).toHaveBeenCalledWith(
      expect.stringContaining("FOR SHARE"),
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

  it("rejects a workspace whose repository binding changed after authentication", async () => {
    mock.findWorkspaceAccess.mockResolvedValue({
      status: "active",
      repositoryUrl: "https://github.com/another-owner/another-repo",
    });
    const collect = vi.fn();
    await expect(
      withWorkspaceSnapshotLock(ctx, mock.caller.repositoryUrl, 5, collect),
    ).rejects.toThrow("repository binding changed");
    expect(collect).not.toHaveBeenCalled();
  });

  it("rejects a stale durable revision before reading workspace files", async () => {
    mock.query.mockResolvedValue({
      rows: [{ revision: "6", activeOperationId: null, leaseValid: null }],
      rowCount: 1,
    });
    const collect = vi.fn();
    await expect(withWorkspaceSnapshotLock(ctx, mock.caller.repositoryUrl, 5, collect)).rejects.toThrow("changed after approval");
    expect(collect).not.toHaveBeenCalled();
  });

  it("blocks snapshots while a workspace write lease is active or expired", async () => {
    mock.query.mockResolvedValue({
      rows: [{ revision: "5", activeOperationId: "operation-123", leaseValid: true }],
      rowCount: 1,
    });
    await expect(withWorkspaceSnapshotLock(ctx, mock.caller.repositoryUrl, 5, async () => undefined)).rejects.toThrow("Another workspace operation is active");

    mock.query.mockResolvedValue({
      rows: [{ revision: "5", activeOperationId: "operation-123", leaseValid: false }],
      rowCount: 1,
    });
    await expect(withWorkspaceSnapshotLock(ctx, mock.caller.repositoryUrl, 5, async () => undefined)).rejects.toThrow("lease expired");
  });

  it("prevents viewers from running project code", async () => {
    mock.requireWorkspaceRepository.mockReturnValue({
      ...mock.caller,
      tenantRole: "viewer",
    });
    await expect(withWorkspaceSnapshotLock(ctx, mock.caller.repositoryUrl, 5, async () => undefined)).rejects.toThrow("write access");
    expect(mock.withDatabaseTransaction).not.toHaveBeenCalled();
  });

  it("returns the durable workspace revision for the verified caller", async () => {
    await expect(getCallerWorkspaceDatabaseRevision(ctx, mock.caller.repositoryUrl)).resolves.toBe(5);
    expect(mock.getWorkspaceDatabaseRevision).toHaveBeenCalledWith(
      expect.anything(),
      mock.tenantId,
      mock.workspaceId,
      mock.userSubject,
      mock.caller.repositoryUrl,
    );
  });
});

describe("getCallerWorkspaceDatabaseRevisionState", () => {
  it("returns durable revision and lock state for the verified caller", async () => {
    await expect(getCallerWorkspaceDatabaseRevisionState(ctx, mock.caller.repositoryUrl)).resolves.toEqual({
      revision: 5, stable: true, leaseValid: null,
    });
    expect(mock.getWorkspaceDatabaseRevisionState).toHaveBeenCalledWith(
      expect.anything(),
      mock.tenantId,
      mock.workspaceId,
      mock.userSubject,
      mock.caller.repositoryUrl,
    );
  });
});
