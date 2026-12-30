import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => {
  const snapshotId = "40000000-0000-4000-8000-000000000004";
  const operation = {
    status: "claimed" as const,
    operationId: "50000000-0000-4000-8000-000000000005",
    renewBeforeWrite: vi.fn(async () => undefined),
    complete: vi.fn(async () => undefined),
    fail: vi.fn(async () => undefined),
  };
  const files = new Map<string, string>();
  const sandbox = {
    readTextFile: vi.fn(async ({ path }: { path: string }) => files.get(path) ?? null),
    writeTextFile: vi.fn(async ({ path, content }: { path: string; content: string }) => {
      files.set(path, content);
    }),
    run: vi.fn(async () => ({
      exitCode: 0,
      stdout: "0\t/workspace/projects/acme/repo\n0\n",
      stderr: "",
    })),
  };
  const caller = {
    tenantId: "10000000-0000-4000-8000-000000000001",
    workspaceId: "20000000-0000-4000-8000-000000000002",
    userSubject: "neon-user-subject-123",
    tenantRole: "member",
    principalId: "10000000-0000-4000-8000-000000000001:neon-user-subject-123",
  };
  const completeMutation = vi.fn();
  const loaded = {
    repository: "acme/repo",
    currentWorkspaceRevision: 4,
    snapshot: {
      id: snapshotId,
      workspaceRevision: 3,
      sourceCommit: null,
    },
    decoded: {
      files: [{ path: "README.md", content: "# restored\n", baseline: null }],
    },
  };
  return {
    snapshotId,
    operation,
    files,
    sandbox,
    caller,
    completeMutation,
    loaded,
    requireWorkspaceCaller: vi.fn(() => caller),
    isWorkspaceRevisionCurrent: vi.fn(() => true),
    getWorkspaceRevision: vi.fn(() => ({ revision: 7, activeMutations: 0 })),
    beginWorkspaceMutation: vi.fn(() => completeMutation),
    listRegisteredWorkspaceFiles: vi.fn(() => [] as string[]),
    registerWorkspaceFile: vi.fn(),
    setWorkspaceBaseline: vi.fn(),
    assertWorkspaceTrackingCapacity: vi.fn(),
    assertWorkspaceCapacity: vi.fn(),
    measureWorkspaceUsage: vi.fn(async () => ({ totalBytes: 0, fileCount: 0 })),
    beginWorkspaceOperation: vi.fn(async () => operation),
    getCallerWorkspaceDatabaseRevisionState: vi.fn(async () => ({
      repository: "acme/repo",
      revision: 4,
      stable: true,
      leaseValid: null,
      repositoryCommit: null,
    })),
    loadLatestWorkspaceSnapshotForRestore: vi.fn(async () => loaded),
    getNeonObjectStorageConfig: vi.fn(() => ({})),
  };
});

vi.mock("eve/tools", () => ({
  defineTool: (definition: unknown) => definition,
}));
vi.mock("../../src/auth/tenant-caller.js", () => ({
  requireWorkspaceCaller: mock.requireWorkspaceCaller,
}));
vi.mock("../../src/sandbox/isolated-node-tests.js", () => ({
  containsHighConfidenceSecret: vi.fn(() => false),
  isSensitiveWorkspacePath: vi.fn(() => false),
}));
vi.mock("../lib/workspace-baselines.js", () => ({
  assertWorkspaceTrackingCapacity: mock.assertWorkspaceTrackingCapacity,
  registerWorkspaceFile: mock.registerWorkspaceFile,
  setWorkspaceBaseline: mock.setWorkspaceBaseline,
  listRegisteredWorkspaceFiles: mock.listRegisteredWorkspaceFiles,
}));
vi.mock("../lib/workspace-revisions.js", () => ({
  beginWorkspaceMutation: mock.beginWorkspaceMutation,
  getWorkspaceRevision: mock.getWorkspaceRevision,
  isWorkspaceRevisionCurrent: mock.isWorkspaceRevisionCurrent,
}));
vi.mock("../lib/workspace-operation.js", () => ({
  beginWorkspaceOperation: mock.beginWorkspaceOperation,
  getCallerWorkspaceDatabaseRevisionState: mock.getCallerWorkspaceDatabaseRevisionState,
}));
vi.mock("../../src/storage/workspace-snapshot-service.js", () => ({
  loadLatestWorkspaceSnapshotForRestore: mock.loadLatestWorkspaceSnapshotForRestore,
}));
vi.mock("../../src/storage/neon-object-storage.js", () => ({
  getNeonObjectStorageConfig: mock.getNeonObjectStorageConfig,
}));
vi.mock("../../src/sandbox/workspace-usage.js", () => ({
  assertWorkspaceCapacity: mock.assertWorkspaceCapacity,
  measureWorkspaceUsage: mock.measureWorkspaceUsage,
}));

import restoreTool from "./restore_workspace_checkpoint.js";

type RestoreInputForTest = {
  repository: string;
  snapshotId: string;
  checkpointRevision: number;
  workspaceRevision: number;
  workspaceDatabaseRevision: number;
};

const input: RestoreInputForTest = {
  repository: "acme/repo",
  snapshotId: mock.snapshotId,
  checkpointRevision: 3,
  workspaceRevision: 2,
  workspaceDatabaseRevision: 4,
};

const definition = restoreTool as unknown as {
  approval: {
    request(context: { toolInput: unknown }): unknown;
    prompt(context: { input: RestoreInputForTest }): string;
  };
  execute(input: RestoreInputForTest, context: unknown): Promise<Record<string, unknown>>;
};

function createContext() {
  return {
    callId: "eve-call-restore-1",
    session: { id: "eve-session-1" },
    abortSignal: new AbortController().signal,
    getSandbox: vi.fn(async () => mock.sandbox),
  };
}

describe("restore_workspace_checkpoint", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("VERCEL", "1");
    mock.files.clear();
    mock.loaded.repository = "acme/repo";
    mock.loaded.currentWorkspaceRevision = 4;
    mock.loaded.snapshot.id = mock.snapshotId;
    mock.loaded.snapshot.workspaceRevision = 3;
    mock.loaded.decoded.files = [
      { path: "README.md", content: "# restored\n", baseline: null },
    ];
    mock.listRegisteredWorkspaceFiles.mockReturnValue([]);
    mock.isWorkspaceRevisionCurrent.mockReturnValue(true);
    mock.measureWorkspaceUsage.mockResolvedValue({ totalBytes: 0, fileCount: 0 });
    mock.getCallerWorkspaceDatabaseRevisionState.mockResolvedValue({
      repository: "acme/repo",
      revision: 4,
      stable: true,
      leaseValid: null,
      repositoryCommit: null,
    });
    mock.loadLatestWorkspaceSnapshotForRestore.mockResolvedValue(mock.loaded);
    mock.beginWorkspaceOperation.mockResolvedValue(mock.operation);
    mock.operation.renewBeforeWrite.mockResolvedValue(undefined);
    mock.operation.complete.mockResolvedValue(undefined);
    mock.operation.fail.mockResolvedValue(undefined);
    mock.sandbox.readTextFile.mockImplementation(async ({ path }) => mock.files.get(path) ?? null);
    mock.sandbox.writeTextFile.mockImplementation(async ({ path, content }) => {
      mock.files.set(path, content);
    });
  });

  it("requires human approval for the exact checkpoint and explains the target", () => {
    expect(definition.approval.request({ toolInput: input })).toBe("user-approval");
    expect(definition.approval.prompt({ input })).toContain(mock.snapshotId);
    expect(definition.approval.prompt({ input })).toContain("acme/repo");
  });

  it("restores verified files, reads them back, and completes the fenced operation", async () => {
    const result = await definition.execute(input, createContext());

    expect(mock.sandbox.writeTextFile).toHaveBeenCalledOnce();
    expect(mock.sandbox.readTextFile).toHaveBeenCalledTimes(2);
    expect(mock.registerWorkspaceFile).toHaveBeenCalledWith("acme/repo", "README.md", false);
    expect(mock.beginWorkspaceMutation).toHaveBeenCalledOnce();
    expect(mock.completeMutation).toHaveBeenCalledOnce();
    expect(mock.operation.complete).toHaveBeenCalledWith(expect.objectContaining({
      snapshotId: mock.snapshotId,
      restoredFileCount: 1,
      restoredBytes: Buffer.byteLength("# restored\n", "utf8"),
    }));
    expect(result).toMatchObject({
      snapshotId: mock.snapshotId,
      repository: "acme/repo",
      restoredFileCount: 1,
      workspaceDatabaseRevisionAfterRestore: 5,
    });
  });

  it("refuses a non-empty session workspace before writing", async () => {
    mock.measureWorkspaceUsage.mockResolvedValue({ totalBytes: 20, fileCount: 1 });

    await expect(definition.execute(input, createContext())).rejects.toThrow("existing files");
    expect(mock.sandbox.writeTextFile).not.toHaveBeenCalled();
    expect(mock.beginWorkspaceMutation).not.toHaveBeenCalled();
    expect(mock.operation.fail).toHaveBeenCalledWith("workspace_restore_failed");
  });

  it("refuses a checkpoint that changed after approval", async () => {
    mock.loaded.snapshot.id = "60000000-0000-4000-8000-000000000006";

    await expect(definition.execute(input, createContext())).rejects.toThrow("changed after approval");
    expect(mock.sandbox.writeTextFile).not.toHaveBeenCalled();
    expect(mock.beginWorkspaceMutation).not.toHaveBeenCalled();
    expect(mock.operation.fail).toHaveBeenCalledWith("workspace_restore_failed");
  });

  it("does not report success when a restored file fails read-back verification", async () => {
    mock.sandbox.readTextFile
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("tampered");

    await expect(definition.execute(input, createContext())).rejects.toThrow("read-back verification");
    expect(mock.operation.complete).not.toHaveBeenCalled();
    expect(mock.operation.fail).not.toHaveBeenCalled();
    expect(mock.completeMutation).toHaveBeenCalledOnce();
  });
});
