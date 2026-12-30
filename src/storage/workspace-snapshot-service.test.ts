import { describe, expect, it, vi } from "vitest";
import { createWorkspaceSnapshotArchive } from "../sandbox/workspace-snapshot-archive.js";
import type { NeonObjectStorage } from "./neon-object-storage.js";
import type { DatabaseTransactionClient } from "../db/transaction.js";
import {
  persistWorkspaceSnapshot,
  loadLatestWorkspaceSnapshotForRestore,
  WorkspaceSnapshotPersistenceError,
  type WorkspaceSnapshotServiceDependencies,
} from "./workspace-snapshot-service.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const operationId = "30000000-0000-4000-8000-000000000003";
const snapshotId = "40000000-0000-4000-8000-000000000004";
const userSubject = "managed-auth-subject-a";
const repository = "https://github.com/acme/engineering-director";

function fixture() {
  const archive = createWorkspaceSnapshotArchive({
    repository: "acme/engineering-director",
    workspaceRevision: 7,
    files: [{ path: "README.md", content: "# durable workspace\n" }],
  });
  const intent = {
    id: snapshotId,
    tenantId,
    workspaceId,
    operationId,
    createdBySubject: userSubject,
    workspaceRevision: 7,
    sourceCommit: null,
    storageProvider: "neon_object_storage",
    bucketName: "engineering-workspaces",
    objectKey: `tenants/${tenantId}/workspaces/${workspaceId}/snapshots/${archive.archiveSha256}.snapshot.gz`,
    archiveSha256: archive.archiveSha256,
    manifestSha256: archive.manifestSha256,
    byteCount: archive.byteCount,
    fileCount: archive.fileCount,
    status: "pending" as const,
  };
  const committed = { ...intent, status: "committed" as const };
  const client = { query: vi.fn(), release: vi.fn() } as unknown as DatabaseTransactionClient;
  const withTransaction = vi.fn(async <T>(_scope: { tenantId: string; workspaceId: string; userSubject: string }, work: (db: DatabaseTransactionClient) => Promise<T>) => work(client));
  const createIntent = vi.fn(async () => intent);
  const commit = vi.fn(async () => ({ snapshot: committed, isLatestCheckpoint: true }));
  const markNeedsReconciliation = vi.fn(async () => undefined);
  const renewLease = vi.fn(async () => undefined);
  let objectExists = false;
  const putArchive = vi.fn(async (_input: Parameters<NeonObjectStorage["putArchive"]>[0]) => {
    objectExists = true;
  });
  const getArchive = vi.fn(async (
    _objectKey: string,
    _signal?: AbortSignal,
  ): Promise<{ body: Buffer; contentLength: number; etag: string | null } | null> =>
    objectExists
      ? { body: archive.body, contentLength: archive.byteCount, etag: '"etag"' }
      : null
  );
  const headArchive = vi.fn(async () => ({ contentLength: archive.byteCount, etag: '"etag"' }));
  const deleteArchive = vi.fn(async () => undefined);
  const storage: NeonObjectStorage = {
    putArchive,
    getArchive,
    headArchive,
    deleteArchive,
  };
  const dependencies: WorkspaceSnapshotServiceDependencies = {
    withTransaction: withTransaction as unknown as WorkspaceSnapshotServiceDependencies["withTransaction"],
    repository: { createIntent, commit, markNeedsReconciliation },
    storage,
  };
  return {
    archive,
    intent,
    committed,
    dependencies,
    renewLease,
    withTransaction,
    createIntent,
    commit,
    markNeedsReconciliation,
    putArchive,
    getArchive,
  };
}

describe("workspace snapshot storage saga", () => {

  it("loads the latest committed checkpoint and verifies its archive before restore", async () => {
    const f = fixture();
    const row = {
      ...f.intent,
      status: "committed",
      repository: "https://github.com/acme/engineering-director",
      currentWorkspaceRevision: "8",
      activeOperationId: null,
      leaseValid: null,
      workspaceStatus: "active",
      memberRole: "owner",
    };
    const dbClient = {
      query: vi.fn(async () => ({ rows: [row], rowCount: 1 })),
      release: vi.fn(),
    };
    const dependencies: WorkspaceSnapshotServiceDependencies = {
      ...f.dependencies,
      withTransaction: async (_scope, work) => work(dbClient as never),
    };
    f.getArchive.mockResolvedValue({
      body: f.archive.body,
      contentLength: f.archive.byteCount,
      etag: '"etag"',
    });

    const loaded = await loadLatestWorkspaceSnapshotForRestore({
      tenantId, workspaceId, userSubject,
    }, dependencies);

    expect(loaded).toMatchObject({
      repository: "acme/engineering-director",
      currentWorkspaceRevision: 8,
      snapshot: { id: snapshotId, status: "committed" },
      decoded: { manifest: { workspaceRevision: 7 }, files: [{ path: "README.md" }] },
    });
    expect(dbClient.query).toHaveBeenCalledOnce();
    expect(f.getArchive).toHaveBeenCalledWith(f.intent.objectKey, undefined);
  });

  it("refuses a missing or corrupted checkpoint object", async () => {
    const missing = fixture();
    const dbClient = {
      query: vi.fn(async () => ({
        rows: [{
          ...missing.intent,
          status: "committed",
          repository: "https://github.com/acme/engineering-director",
          currentWorkspaceRevision: "8",
          activeOperationId: null,
          leaseValid: null,
          workspaceStatus: "active",
          memberRole: "owner",
        }],
        rowCount: 1,
      })),
      release: vi.fn(),
    };
    const dependencies: WorkspaceSnapshotServiceDependencies = {
      ...missing.dependencies,
      withTransaction: async (_scope, work) => work(dbClient as never),
    };
    missing.getArchive.mockResolvedValue(null);
    await expect(loadLatestWorkspaceSnapshotForRestore({
      tenantId, workspaceId, userSubject,
    }, dependencies)).rejects.toThrow("missing or has an invalid size");
  });

  it("reserves metadata, uploads, downloads for verification, then commits", async () => {
    const f = fixture();
    const result = await persistWorkspaceSnapshot({
      tenantId, workspaceId, userSubject, operationId, archive: f.archive, renewLease: f.renewLease,
    }, f.dependencies);

    expect(result).toEqual({
      snapshotId,
      objectKey: f.intent.objectKey,
      archiveSha256: f.archive.archiveSha256,
      manifestSha256: f.archive.manifestSha256,
      byteCount: f.archive.byteCount,
      fileCount: f.archive.fileCount,
      isLatestCheckpoint: true,
    });
    expect(f.withTransaction).toHaveBeenCalledTimes(2);
    expect(f.createIntent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      tenantId, workspaceId, userSubject, operationId,
      repository: "acme/engineering-director",
      workspaceRevision: 7,
      archiveSha256: f.archive.archiveSha256,
      manifestSha256: f.archive.manifestSha256,
    }));
    expect(f.putArchive).toHaveBeenCalledWith({
      objectKey: f.intent.objectKey,
      body: f.archive.body,
      sha256: f.archive.archiveSha256,
      signal: undefined,
    });
    expect(f.getArchive).toHaveBeenNthCalledWith(1, f.intent.objectKey, undefined);
    expect(f.getArchive).toHaveBeenNthCalledWith(2, f.intent.objectKey, undefined);
    expect(f.putArchive).toHaveBeenCalledOnce();
    expect(f.commit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      snapshotId,
      verifiedArchiveSha256: f.archive.archiveSha256,
      verifiedByteCount: f.archive.byteCount,
    }));
    expect(f.markNeedsReconciliation).not.toHaveBeenCalled();
  });

  it("does not upload again when the content-addressed object already exists and verifies", async () => {
    const f = fixture();
    f.getArchive.mockImplementation(async () => ({
      body: f.archive.body,
      contentLength: f.archive.byteCount,
      etag: '"existing"',
    }));
    const result = await persistWorkspaceSnapshot({
      tenantId, workspaceId, userSubject, operationId, archive: f.archive, renewLease: f.renewLease,
    }, f.dependencies);
    expect(result.snapshotId).toBe(snapshotId);
    expect(f.getArchive).toHaveBeenCalledOnce();
    expect(f.putArchive).not.toHaveBeenCalled();
  });

  it("quarantines ambiguous reservation failures until reconciliation", async () => {
    const f = fixture();
    f.createIntent.mockRejectedValue(new Error("database unavailable"));
    await expect(persistWorkspaceSnapshot({
      tenantId, workspaceId, userSubject, operationId, archive: f.archive, renewLease: f.renewLease,
    }, f.dependencies)).rejects.toMatchObject({
      name: "WorkspaceSnapshotPersistenceError",
      intentMayExist: true,
      cause: expect.objectContaining({ message: "database unavailable" }),
    });
    expect(f.putArchive).not.toHaveBeenCalled();
    expect(f.markNeedsReconciliation).not.toHaveBeenCalled();
  });

  it("marks the durable intent for reconciliation when upload outcome is uncertain", async () => {
    const f = fixture();
    f.putArchive.mockRejectedValue(new Error("network timeout"));
    await expect(persistWorkspaceSnapshot({
      tenantId, workspaceId, userSubject, operationId, archive: f.archive, renewLease: f.renewLease,
    }, f.dependencies)).rejects.toMatchObject({
      name: "WorkspaceSnapshotPersistenceError",
      intentMayExist: true,
      cause: expect.objectContaining({ message: "network timeout" }),
    });
    expect(f.markNeedsReconciliation).toHaveBeenCalledWith(expect.anything(), {
      tenantId, workspaceId, userSubject, snapshotId, errorCode: "snapshot_storage_uncertain",
    });
    expect(f.commit).not.toHaveBeenCalled();
  });

  it("marks reconciliation when the stored object is absent or fails verification", async () => {
    const missing = fixture();
    missing.getArchive.mockImplementation(async () => null);
    await expect(persistWorkspaceSnapshot({
      tenantId, workspaceId, userSubject, operationId, archive: missing.archive, renewLease: missing.renewLease,
    }, missing.dependencies)).rejects.toMatchObject({ intentMayExist: true });
    expect(missing.markNeedsReconciliation).toHaveBeenCalledOnce();

    const tampered = fixture();
    const tamperedBody = Buffer.from(tampered.archive.body);
    tamperedBody[0] ^= 1;
    tampered.getArchive
      .mockImplementationOnce(async () => null)
      .mockImplementation(async () => ({
        body: tamperedBody,
        contentLength: tamperedBody.byteLength,
        etag: null,
      }));
    await expect(persistWorkspaceSnapshot({
      tenantId, workspaceId, userSubject, operationId, archive: tampered.archive, renewLease: tampered.renewLease,
    }, tampered.dependencies)).rejects.toMatchObject({
      intentMayExist: true,
      cause: expect.any(Error),
    });
    expect(tampered.markNeedsReconciliation).toHaveBeenCalledOnce();
  });

  it("does not reserve a row when cancellation arrives before the operation starts", async () => {
    const f = fixture();
    const controller = new AbortController();
    controller.abort();
    await expect(persistWorkspaceSnapshot({
      tenantId, workspaceId, userSubject, operationId, archive: f.archive, renewLease: f.renewLease,
      signal: controller.signal,
    }, f.dependencies)).rejects.toThrow("cancelled before reservation");
    expect(f.createIntent).not.toHaveBeenCalled();
    expect(f.putArchive).not.toHaveBeenCalled();
  });

  it("marks reconciliation when the final database commit fails after upload", async () => {
    const f = fixture();
    f.commit.mockRejectedValue(new Error("database unavailable"));
    await expect(persistWorkspaceSnapshot({
      tenantId, workspaceId, userSubject, operationId, archive: f.archive, renewLease: f.renewLease,
    }, f.dependencies)).rejects.toMatchObject({
      intentMayExist: true,
      cause: expect.objectContaining({ message: "database unavailable" }),
    });
    expect(f.markNeedsReconciliation).toHaveBeenCalledOnce();
  });

  it("rejects tampered archive metadata before creating a database intent", async () => {
    const f = fixture();
    const invalidArchive = {
      ...f.archive,
      byteCount: f.archive.byteCount + 1,
    };
    await expect(persistWorkspaceSnapshot({
      tenantId, workspaceId, userSubject, operationId, archive: invalidArchive, renewLease: f.renewLease,
    }, f.dependencies)).rejects.toThrow("metadata does not match");
    expect(f.createIntent).not.toHaveBeenCalled();
  });
});
