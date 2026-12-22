import { defineTool } from "eve/tools";
import { z } from "zod";
import {
  getCallerWorkspaceDatabaseRevision,
  getCallerWorkspaceDatabaseRevisionState,
  beginWorkspaceOperation,
} from "../lib/workspace-operation.js";
import {
  getWorkspaceBaseline,
  getWorkspaceFileRecord,
  listRegisteredWorkspaceFiles,
} from "../lib/workspace-baselines.js";
import { isWorkspaceRevisionCurrent } from "../lib/workspace-revisions.js";
import { requireWorkspaceCaller } from "../../src/auth/tenant-caller.js";
import { getNeonObjectStorageConfig } from "../../src/storage/neon-object-storage.js";
import { persistWorkspaceSnapshot, WorkspaceSnapshotPersistenceError } from "../../src/storage/workspace-snapshot-service.js";
import { createWorkspaceSnapshotArchive } from "../../src/sandbox/workspace-snapshot-archive.js";
import { validateWorkspaceProvenance } from "../../src/sandbox/workspace-provenance.js";
import { containsHighConfidenceSecret, isSensitiveWorkspacePath } from "../../src/sandbox/isolated-node-tests.js";
import { validateWorkspaceText, workspaceFilePath } from "../../src/sandbox/workspace-path.js";
import type { SnapshotFileInput } from "../../src/sandbox/workspace-snapshot-archive.js";

const inputSchema = z.object({
  repository: z.string().min(1).max(300),
  workspaceRevision: z.number().int().nonnegative(),
  workspaceDatabaseRevision: z.number().int().nonnegative(),
});

type CheckpointInput = z.infer<typeof inputSchema>;

function canonicalRepository(repository: string): string {
  return workspaceFilePath(repository, "README.md").repository;
}

function snapshotPaths(repository: string): string[] {
  const paths = listRegisteredWorkspaceFiles(repository);
  if (paths.length < 1 || paths.length > 400) {
    throw new Error("The workspace must contain between 1 and 400 registered files before it can be checkpointed.");
  }
  if (paths.some(isSensitiveWorkspacePath)) {
    throw new Error("The workspace contains a path that may hold credentials. Remove sensitive files before creating a checkpoint.");
  }
  return paths;
}

function sourceCommitFor(repository: string, paths: string[]): string | null {
  const records = paths.map((path) => {
    const file = getWorkspaceFileRecord(repository, path);
    const baseline = getWorkspaceBaseline(repository, path);
    return {
      repository: file?.repository ?? "",
      path: file?.path ?? path,
      hasBaseline: file?.hasBaseline ?? false,
      ...(baseline ? { baselineCommitSha: baseline.commitSha } : {}),
    };
  });
  const firstBaseline = paths
    .map((path) => getWorkspaceBaseline(repository, path)?.commitSha.toLowerCase())
    .find((value): value is string => Boolean(value));
  if (validateWorkspaceProvenance(repository, firstBaseline ?? "0".repeat(40), records)) {
    throw new Error("The workspace contains inconsistent or untrusted source-file provenance.");
  }
  for (const path of paths) {
    const file = getWorkspaceFileRecord(repository, path);
    if (!file) throw new Error("A registered workspace file has no trusted tracking record.");
    if (file.hasBaseline && !getWorkspaceBaseline(repository, path)) {
      throw new Error("An original repository file is missing its immutable baseline metadata.");
    }
  }
  return firstBaseline ?? null;
}

function approvalPrompt(input: CheckpointInput): string {
  const repository = canonicalRepository(input.repository);
  const paths = snapshotPaths(repository);
  const visiblePaths = paths.slice(0, 30).map((path) => `- ${path}`);
  if (paths.length > visiblePaths.length) {
    visiblePaths.push(`- ...and ${paths.length - visiblePaths.length} more files`);
  }
  return [
    `Create a durable checkpoint for ${repository}?`,
    `Session workspace revision: ${input.workspaceRevision}`,
    `Durable workspace revision: ${input.workspaceDatabaseRevision}`,
    `Files included: ${paths.length}`,
    ...visiblePaths,
    "",
    "The checkpoint contains the current registered UTF-8 text files and trusted source-baseline metadata.",
    "The archive is compressed, content-addressed, and stored in the private workspace object bucket.",
    "The server verifies the uploaded bytes and SHA-256 before committing the checkpoint in Postgres.",
    "Sensitive file paths and high-confidence credential patterns are refused. No source code is published to GitHub.",
    "This action writes to persistent storage and creates an auditable workspace checkpoint.",
  ].join("\n");
}

export default defineTool({
  description: "After explicit human approval, create a durable, immutable checkpoint of the current authenticated workspace. Includes only registered UTF-8 text files from the selected repository, verifies source provenance, stores a bounded compressed archive in private Neon Object Storage, downloads and verifies the stored bytes, then commits tenant-scoped metadata and the latest-checkpoint pointer in Postgres. Sensitive paths are refused. It never publishes files to GitHub.",
  inputSchema,
  approval: {
    request: ({ toolInput }) => {
      if (process.env.VERCEL !== "1") {
        return { type: "denied", reason: "Durable workspace checkpoints are available only in the hosted application runtime." };
      }
      const parsed = inputSchema.safeParse(toolInput);
      if (!parsed.success) {
        return { type: "denied", reason: "The checkpoint request is invalid." };
      }
      try {
        const repository = canonicalRepository(parsed.data.repository);
        if (!isWorkspaceRevisionCurrent(repository, parsed.data.workspaceRevision)) {
          return { type: "denied", reason: "The session workspace changed. Read the current revision and request approval again." };
        }
        const paths = snapshotPaths(repository);
        sourceCommitFor(repository, paths);
        getNeonObjectStorageConfig();
        return "user-approval";
      } catch (error) {
        return {
          type: "denied",
          reason: error instanceof Error ? error.message : "The workspace is not ready for a durable checkpoint.",
        };
      }
    },
    prompt: ({ input }) => approvalPrompt(input),
  },
  async execute(input, ctx) {
    if (process.env.VERCEL !== "1") {
      throw new Error("Durable workspace checkpoints are available only in the hosted application runtime.");
    }
    const repository = canonicalRepository(input.repository);
    const caller = requireWorkspaceCaller(ctx);
    if (caller.tenantRole === "viewer") {
      throw new Error("An active workspace member with write access is required to checkpoint this workspace.");
    }
    if (!isWorkspaceRevisionCurrent(repository, input.workspaceRevision)) {
      throw new Error("The approved session workspace revision is stale. Request a fresh checkpoint approval.");
    }

    const databaseState = await getCallerWorkspaceDatabaseRevisionState(ctx);
    if (
      !databaseState.stable ||
      databaseState.revision !== input.workspaceDatabaseRevision ||
      databaseState.leaseValid !== null
    ) {
      throw new Error("The durable workspace changed or has an active operation. Read the current revision and request checkpoint approval again.");
    }

    const operation = await beginWorkspaceOperation(
      ctx as typeof ctx & { callId: string },
      "workspace_snapshot",
      { repository, workspaceRevision: input.workspaceRevision, workspaceDatabaseRevision: input.workspaceDatabaseRevision },
    );
    if (operation.status === "replay") return operation.result;

    let snapshotPersisted = false;
    try {
      const currentDatabaseRevision = await getCallerWorkspaceDatabaseRevision(ctx);
      if (currentDatabaseRevision !== input.workspaceDatabaseRevision) {
        throw new Error("The durable workspace changed after approval. Read the current revision and request approval again.");
      }
      if (!isWorkspaceRevisionCurrent(repository, input.workspaceRevision)) {
        throw new Error("The session workspace changed after approval. Request a fresh checkpoint approval.");
      }

      const paths = snapshotPaths(repository);
      const baselineSourceCommit = sourceCommitFor(repository, paths);
      if (
        databaseState.repositoryCommit &&
        baselineSourceCommit &&
        databaseState.repositoryCommit !== baselineSourceCommit
      ) {
        throw new Error("The workspace baseline commit does not match its registered repository commit.");
      }
      const sourceCommit = databaseState.repositoryCommit ?? baselineSourceCommit;
      const sandbox = await ctx.getSandbox();
      const files: SnapshotFileInput[] = [];
      let totalBytes = 0;
      for (let index = 0; index < paths.length; index += 1) {
        if (index % 20 === 0) await operation.renewBeforeWrite();
        const path = paths[index];
        const target = workspaceFilePath(repository, path);
        const content = await sandbox.readTextFile({ path: target.path });
        if (content === null) {
          throw new Error("A registered workspace file is missing. The checkpoint was not created.");
        }
        totalBytes += validateWorkspaceText(content);
        if (totalBytes > 20_000_000) {
          throw new Error("The workspace exceeds the 20 MB checkpoint limit.");
        }
        if (containsHighConfidenceSecret(content)) {
          throw new Error("A workspace file contains a high-confidence credential pattern. Remove it before creating a durable checkpoint.");
        }
        const fileRecord = getWorkspaceFileRecord(repository, path);
        const baseline = getWorkspaceBaseline(repository, path);
        if (!fileRecord) {
          throw new Error("A workspace file lost its tracking record during checkpoint collection.");
        }
        files.push({
          path,
          content,
          ...(fileRecord.hasBaseline && baseline ? {
            baseline: {
              commitSha: baseline.commitSha,
              sha256: baseline.sha256,
              sizeBytes: baseline.sizeBytes,
            },
          } : {}),
        });
      }
      if (!isWorkspaceRevisionCurrent(repository, input.workspaceRevision)) {
        throw new Error("The session workspace changed while the checkpoint was being collected.");
      }

      const archive = createWorkspaceSnapshotArchive({
        repository,
        workspaceRevision: input.workspaceDatabaseRevision,
        sourceCommit,
        files,
      });
      const persisted = await persistWorkspaceSnapshot({
        tenantId: caller.tenantId,
        workspaceId: caller.workspaceId,
        userSubject: caller.userSubject,
        operationId: operation.operationId,
        archive,
        renewLease: operation.renewBeforeWrite,
        signal: ctx.abortSignal,
      });
      snapshotPersisted = true;
      const result = {
        status: "checkpoint_created",
        snapshotId: persisted.snapshotId,
        repository,
        workspaceRevision: input.workspaceDatabaseRevision,
        fileCount: persisted.fileCount,
        byteCount: persisted.byteCount,
        archiveSha256: persisted.archiveSha256,
        manifestSha256: persisted.manifestSha256,
        isLatestCheckpoint: persisted.isLatestCheckpoint,
      };
      await operation.complete(result);
      return result;
    } catch (error) {
      if (!snapshotPersisted && !(error instanceof WorkspaceSnapshotPersistenceError && error.intentMayExist)) {
        try {
          await operation.fail("checkpoint_creation_failed");
        } catch {
          // Preserve the original error; a committed snapshot must never be relabeled as a failed operation.
        }
      }
      throw error;
    }
  },
});
