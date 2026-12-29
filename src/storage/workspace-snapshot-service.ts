import {
  commitWorkspaceSnapshot,
  createWorkspaceSnapshotIntent,
  markWorkspaceSnapshotNeedsReconciliation,
  getLatestCommittedWorkspaceSnapshot,
  getCommittedWorkspaceSnapshotById,
  WorkspaceSnapshotError,
  type WorkspaceSnapshotRecord,
} from "../db/workspace-snapshots.js";
import type { DatabaseTransactionClient } from "../db/transaction.js";
import { withAuthenticatedWorkspaceTransaction } from "../db/workspace-transaction.js";
import {
  decodeWorkspaceSnapshotArchive,
  type WorkspaceSnapshotArchive,
  type DecodedWorkspaceSnapshot,
} from "../sandbox/workspace-snapshot-archive.js";
import {
  createS3CompatibleObjectStorage,
  getS3CompatibleObjectStorageConfig,
} from "./s3-compatible-object-storage.js";
import type { WorkspaceObjectStorage } from "./workspace-object-storage.js";

type TransactionRunner = <T>(
  scope: { tenantId: string; workspaceId: string; userSubject: string },
  work: (client: DatabaseTransactionClient) => Promise<T>,
) => Promise<T>;

interface SnapshotRepository {
  createIntent: typeof createWorkspaceSnapshotIntent;
  commit: typeof commitWorkspaceSnapshot;
  markNeedsReconciliation: typeof markWorkspaceSnapshotNeedsReconciliation;
}

export interface WorkspaceSnapshotServiceDependencies {
  withTransaction: TransactionRunner;
  repository: SnapshotRepository;
  storage: WorkspaceObjectStorage;
}

export class WorkspaceSnapshotPersistenceError extends Error {
  constructor(
    message: string,
    readonly intentMayExist: boolean,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "WorkspaceSnapshotPersistenceError";
  }
}

export interface PersistWorkspaceSnapshotInput {
  tenantId: string;
  workspaceId: string;
  userSubject: string;
  operationId: string;
  archive: WorkspaceSnapshotArchive;
  renewLease(): Promise<void>;
  signal?: AbortSignal;
}

export interface PersistWorkspaceSnapshotResult {
  snapshotId: string;
  objectKey: string;
  archiveSha256: string;
  manifestSha256: string;
  byteCount: number;
  fileCount: number;
  isLatestCheckpoint: boolean;
}

function createDefaultDependencies(): WorkspaceSnapshotServiceDependencies {
  return {
    withTransaction: (scope, work) => withAuthenticatedWorkspaceTransaction(scope, work),
    repository: {
      createIntent: createWorkspaceSnapshotIntent,
      commit: commitWorkspaceSnapshot,
      markNeedsReconciliation: markWorkspaceSnapshotNeedsReconciliation,
    },
    storage: createS3CompatibleObjectStorage(getS3CompatibleObjectStorageConfig()),
  };
}

/**
 * Durable snapshot saga:
 * 1. Verify the compressed archive and reserve a pending Postgres record.
 * 2. Upload to a content-addressed private object key.
 * 3. Download and verify the stored bytes and manifest.
 * 4. Commit the Postgres reference only after remote verification.
 *
 * If an external side effect may have completed but the final database commit
 * did not, leave a durable reconciliation state rather than guessing.
 */
export async function persistWorkspaceSnapshot(
  input: PersistWorkspaceSnapshotInput,
  dependencies?: WorkspaceSnapshotServiceDependencies,
): Promise<PersistWorkspaceSnapshotResult> {
  if (input.signal?.aborted) {
    throw new Error("Workspace snapshot was cancelled before reservation.");
  }

  const decoded = decodeWorkspaceSnapshotArchive({
    body: input.archive.body,
    expectedArchiveSha256: input.archive.archiveSha256,
    expectedManifestSha256: input.archive.manifestSha256,
    expectedRepository: input.archive.manifest.repository,
  });
  if (
    input.archive.byteCount !== input.archive.body.byteLength ||
    input.archive.fileCount !== decoded.files.length ||
    input.archive.manifest.workspaceRevision !== decoded.manifest.workspaceRevision ||
    input.archive.manifest.sourceCommit !== decoded.manifest.sourceCommit
  ) {
    throw new Error("Workspace snapshot archive metadata does not match its verified contents.");
  }

  const activeDependencies = dependencies ?? createDefaultDependencies();
  await input.renewLease();

  let intent: WorkspaceSnapshotRecord;
  try {
    intent = await activeDependencies.withTransaction(
      { tenantId: input.tenantId, workspaceId: input.workspaceId, userSubject: input.userSubject },
      (client) =>
      activeDependencies.repository.createIntent(client, {
        tenantId: input.tenantId,
        workspaceId: input.workspaceId,
        userSubject: input.userSubject,
        repository: decoded.manifest.repository,
        operationId: input.operationId,
        workspaceRevision: decoded.manifest.workspaceRevision,
        sourceCommit: decoded.manifest.sourceCommit,
        archiveSha256: input.archive.archiveSha256,
        manifestSha256: input.archive.manifestSha256,
        byteCount: input.archive.byteCount,
        fileCount: input.archive.fileCount,
      }),
    );
  } catch (error) {
    if (error instanceof WorkspaceSnapshotError) throw error;
    throw new WorkspaceSnapshotPersistenceError(
      "The snapshot reservation outcome is uncertain and requires reconciliation.",
      true,
      { cause: error },
    );
  }

  if (intent.status === "delete_pending" || intent.status === "deleted") {
    throw new Error("The workspace snapshot is already being deleted or has been deleted.");
  }

  try {
    if (input.signal?.aborted) {
      throw new Error("Workspace snapshot was cancelled after reservation.");
    }
    await input.renewLease();
    let stored = await activeDependencies.storage.getArchive(intent.objectKey, input.signal);
    if (!stored) {
      await input.renewLease();
      await activeDependencies.storage.putArchive({
        objectKey: intent.objectKey,
        body: input.archive.body,
        sha256: intent.archiveSha256,
        signal: input.signal,
      });
      stored = await activeDependencies.storage.getArchive(intent.objectKey, input.signal);
    }
    if (
      !stored ||
      stored.contentLength !== intent.byteCount ||
      stored.body.byteLength !== intent.byteCount
    ) {
      throw new Error("The uploaded workspace snapshot could not be verified.");
    }
    const verified = decodeWorkspaceSnapshotArchive({
      body: stored.body,
      expectedArchiveSha256: intent.archiveSha256,
      expectedManifestSha256: intent.manifestSha256,
      expectedRepository: decoded.manifest.repository,
    });
    if (
      verified.manifest.workspaceRevision !== intent.workspaceRevision ||
      verified.manifest.sourceCommit !== intent.sourceCommit ||
      verified.files.length !== intent.fileCount
    ) {
      throw new Error("The stored workspace snapshot manifest does not match its reserved metadata.");
    }

    if (input.signal?.aborted) {
      throw new Error("Workspace snapshot was cancelled before metadata commit.");
    }
    await input.renewLease();
    const committed = await activeDependencies.withTransaction(
      { tenantId: input.tenantId, workspaceId: input.workspaceId, userSubject: input.userSubject },
      (client) =>
      activeDependencies.repository.commit(client, {
        tenantId: input.tenantId,
        workspaceId: input.workspaceId,
        userSubject: input.userSubject,
        snapshotId: intent.id,
        verifiedArchiveSha256: intent.archiveSha256,
        verifiedByteCount: stored.contentLength,
      }),
    );

    return {
      snapshotId: committed.snapshot.id,
      objectKey: committed.snapshot.objectKey,
      archiveSha256: committed.snapshot.archiveSha256,
      manifestSha256: committed.snapshot.manifestSha256,
      byteCount: committed.snapshot.byteCount,
      fileCount: committed.snapshot.fileCount,
      isLatestCheckpoint: committed.isLatestCheckpoint,
    };
  } catch (error) {
    try {
      await activeDependencies.withTransaction(
        { tenantId: input.tenantId, workspaceId: input.workspaceId, userSubject: input.userSubject },
        (client) => activeDependencies.repository.markNeedsReconciliation(client, {
          tenantId: input.tenantId,
          workspaceId: input.workspaceId,
          userSubject: input.userSubject,
          snapshotId: intent.id,
          errorCode: input.signal?.aborted ? "snapshot_cancelled" : "snapshot_storage_uncertain",
        }),
      );
    } catch {
      // The pending row is itself durable evidence for the reconciliation worker.
    }
    throw new WorkspaceSnapshotPersistenceError(
      "The workspace snapshot requires reconciliation after an uncertain storage operation.",
      true,
      { cause: error },
    );
  }
}


export interface LoadedWorkspaceSnapshotForRestore {
  snapshot: WorkspaceSnapshotRecord;
  repository: string;
  currentWorkspaceRevision: number;
  decoded: DecodedWorkspaceSnapshot;
}

/** Reads and verifies the latest committed checkpoint without modifying the workspace. */
export async function loadLatestWorkspaceSnapshotForRestore(
  input: {
    tenantId: string;
    workspaceId: string;
    userSubject: string;
    expectedOperationId?: string;
    signal?: AbortSignal;
  },
  dependencies?: WorkspaceSnapshotServiceDependencies,
): Promise<LoadedWorkspaceSnapshotForRestore> {
  if (input.signal?.aborted) {
    throw new Error("Workspace checkpoint retrieval was cancelled.");
  }
  const activeDependencies = dependencies ?? createDefaultDependencies();
  const metadata = await activeDependencies.withTransaction(
    { tenantId: input.tenantId, workspaceId: input.workspaceId, userSubject: input.userSubject },
    (client) =>
    getLatestCommittedWorkspaceSnapshot(client, {
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      userSubject: input.userSubject,
      ...(input.expectedOperationId ? { expectedOperationId: input.expectedOperationId } : {}),
    }),
  );

  const stored = await activeDependencies.storage.getArchive(
    metadata.snapshot.objectKey,
    input.signal,
  );
  if (
    !stored ||
    stored.contentLength !== metadata.snapshot.byteCount ||
    stored.body.byteLength !== metadata.snapshot.byteCount
  ) {
    throw new Error("The latest workspace checkpoint is missing or has an invalid size.");
  }

  const decoded = decodeWorkspaceSnapshotArchive({
    body: stored.body,
    expectedArchiveSha256: metadata.snapshot.archiveSha256,
    expectedManifestSha256: metadata.snapshot.manifestSha256,
    expectedRepository: metadata.repository,
  });
  if (
    decoded.manifest.workspaceRevision !== metadata.snapshot.workspaceRevision ||
    decoded.manifest.sourceCommit !== metadata.snapshot.sourceCommit ||
    decoded.files.length !== metadata.snapshot.fileCount
  ) {
    throw new Error("The workspace checkpoint manifest does not match its committed Postgres metadata.");
  }
  return { ...metadata, decoded };
}


export interface LoadedCommittedWorkspaceSnapshotForWorker {
  snapshot: WorkspaceSnapshotRecord;
  repository: string;
  currentWorkspaceRevision: number;
  archive: Buffer;
  decoded: DecodedWorkspaceSnapshot;
}

/**
 * Loads one exact committed snapshot for a paired worker. It never resolves
 * through the workspace's mutable latest-checkpoint pointer.
 */
export async function loadCommittedWorkspaceSnapshotForWorker(
  input: {
    tenantId: string;
    workspaceId: string;
    snapshotId: string;
    userSubject: string;
    signal?: AbortSignal;
  },
  dependencies?: WorkspaceSnapshotServiceDependencies,
): Promise<LoadedCommittedWorkspaceSnapshotForWorker> {
  if (input.signal?.aborted) {
    throw new Error("Worker snapshot retrieval was cancelled.");
  }
  const activeDependencies = dependencies ?? createDefaultDependencies();
  const metadata = await activeDependencies.withTransaction(
    { tenantId: input.tenantId, workspaceId: input.workspaceId, userSubject: input.userSubject },
    (client) => getCommittedWorkspaceSnapshotById(client, {
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      snapshotId: input.snapshotId,
      userSubject: input.userSubject,
    }),
  );

  if (metadata.snapshot.byteCount > 20_000_000 || metadata.snapshot.fileCount > 400) {
    throw new Error("The committed snapshot exceeds the local worker transfer budget.");
  }
  const stored = await activeDependencies.storage.getArchive(
    metadata.snapshot.objectKey,
    input.signal,
  );
  if (
    !stored ||
    stored.contentLength !== metadata.snapshot.byteCount ||
    stored.body.byteLength !== metadata.snapshot.byteCount
  ) {
    throw new Error("The exact committed worker snapshot is missing or has an invalid size.");
  }
  const decoded = decodeWorkspaceSnapshotArchive({
    body: stored.body,
    expectedArchiveSha256: metadata.snapshot.archiveSha256,
    expectedManifestSha256: metadata.snapshot.manifestSha256,
    expectedRepository: metadata.repository,
  });
  if (
    decoded.manifest.workspaceRevision !== metadata.snapshot.workspaceRevision ||
    decoded.manifest.sourceCommit !== metadata.snapshot.sourceCommit ||
    decoded.files.length !== metadata.snapshot.fileCount
  ) {
    throw new Error("The exact worker snapshot does not match its committed metadata.");
  }
  return {
    ...metadata,
    archive: stored.body,
    decoded,
  };
}
