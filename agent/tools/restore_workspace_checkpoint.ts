import { defineTool } from "eve/tools";
import { z } from "zod";
import { requireWorkspaceCaller } from "../../src/auth/tenant-caller.js";
import { workspaceFilePath, validateWorkspaceText } from "../../src/sandbox/workspace-path.js";
import { containsHighConfidenceSecret, isSensitiveWorkspacePath } from "../../src/sandbox/isolated-node-tests.js";
import {
  assertWorkspaceTrackingCapacity,
  registerWorkspaceFile,
  setWorkspaceBaseline,
  listRegisteredWorkspaceFiles,
} from "../lib/workspace-baselines.js";
import {
  assertWorkspaceCapacity,
  measureWorkspaceUsage,
} from "../../src/sandbox/workspace-usage.js";
import {
  beginWorkspaceMutation,
  getWorkspaceRevision,
  isWorkspaceRevisionCurrent,
} from "../lib/workspace-revisions.js";
import {
  beginWorkspaceOperation,
  getCallerWorkspaceDatabaseRevisionState,
} from "../lib/workspace-operation.js";
import { loadLatestWorkspaceSnapshotForRestore } from "../../src/storage/workspace-snapshot-service.js";
import { getNeonObjectStorageConfig } from "../../src/storage/neon-object-storage.js";

const inputSchema = z.object({
  repository: z.string().min(1).max(300),
  snapshotId: z.string().uuid(),
  checkpointRevision: z.number().int().nonnegative(),
  workspaceRevision: z.number().int().nonnegative(),
  workspaceDatabaseRevision: z.number().int().nonnegative(),
});

type RestoreInput = z.infer<typeof inputSchema>;

function canonicalRepository(repository: string): string {
  return workspaceFilePath(repository, "README.md").repository;
}

export default defineTool({
  description: "Restore a previously committed durable checkpoint into an empty session workspace. This writes the checkpoint's registered files into the current workspace, restores their immutable source-baseline metadata, and does not write to GitHub. It requires explicit human approval and refuses to overwrite existing workspace files.",
  inputSchema,
  approval: {
    request: ({ toolInput }) => {
      if (process.env.VERCEL !== "1") {
        return { type: "denied", reason: "Workspace checkpoint restore is available only in the hosted application runtime." };
      }
      const parsed = inputSchema.safeParse(toolInput);
      if (!parsed.success) {
        return { type: "denied", reason: "The checkpoint restore request is invalid." };
      }
      try {
        const repository = canonicalRepository(parsed.data.repository);
        if (!isWorkspaceRevisionCurrent(repository, parsed.data.workspaceRevision)) {
          return { type: "denied", reason: "The session workspace changed. Read the current revision and request restore approval again." };
        }
        if (listRegisteredWorkspaceFiles(repository).length !== 0) {
          return { type: "denied", reason: "Restore is allowed only into an empty session workspace." };
        }
        getNeonObjectStorageConfig();
        return "user-approval";
      } catch (error) {
        return {
          type: "denied",
          reason: error instanceof Error ? error.message : "The workspace is not ready for restore.",
        };
      }
    },
    prompt: ({ input }) =>
      `Restore checkpoint ${input.snapshotId} (source workspace revision ${input.checkpointRevision}) into the empty ${canonicalRepository(input.repository)} session workspace. This writes files to the current workspace but does not modify GitHub. The current durable workspace revision is ${input.workspaceDatabaseRevision}. Approve only if you intend to restore this exact checkpoint.`,
  },
  async execute(input: RestoreInput, ctx) {
    if (process.env.VERCEL !== "1") {
      throw new Error("Workspace checkpoint restore is available only in the hosted application runtime.");
    }
    const repository = canonicalRepository(input.repository);
    const caller = requireWorkspaceCaller(ctx);
    if (caller.tenantRole === "viewer") {
      throw new Error("An active workspace member with write access is required to restore a checkpoint.");
    }
    if (!isWorkspaceRevisionCurrent(repository, input.workspaceRevision)) {
      throw new Error("The session workspace changed after approval. Read the current revision and request restore approval again.");
    }
    const databaseState = await getCallerWorkspaceDatabaseRevisionState(ctx);
    if (
      repository !== databaseState.repository ||
      !databaseState.stable ||
      databaseState.revision !== input.workspaceDatabaseRevision ||
      databaseState.leaseValid !== null
    ) {
      throw new Error("The durable workspace changed after approval. Read the current revision and request restore approval again.");
    }
    if (listRegisteredWorkspaceFiles(repository).length !== 0) {
      throw new Error("Restore is allowed only into an empty session workspace.");
    }

    const operation = await beginWorkspaceOperation(ctx, "workspace_restore", {
      repository,
      snapshotId: input.snapshotId,
      checkpointRevision: input.checkpointRevision,
      workspaceRevision: input.workspaceRevision,
      workspaceDatabaseRevision: input.workspaceDatabaseRevision,
    });
    if (operation.status === "replay") {
      return operation.result;
    }

    let mutationStarted = false;
    let completeMutation: (() => void) | undefined;
    try {
      await operation.renewBeforeWrite();
      const loaded = await loadLatestWorkspaceSnapshotForRestore({
        tenantId: caller.tenantId,
        workspaceId: caller.workspaceId,
        userSubject: caller.userSubject,
        expectedOperationId: operation.operationId,
        signal: ctx.abortSignal,
      });
      if (
        loaded.snapshot.id !== input.snapshotId ||
        loaded.snapshot.workspaceRevision !== input.checkpointRevision ||
        loaded.repository !== repository ||
        loaded.currentWorkspaceRevision !== input.workspaceDatabaseRevision
      ) {
        throw new Error("The selected checkpoint or workspace revision changed after approval.");
      }
      if (listRegisteredWorkspaceFiles(repository).length !== 0) {
        throw new Error("The session workspace is no longer empty. Refusing to overwrite existing files.");
      }

      const entries = loaded.decoded.files.map((file) => {
        if (isSensitiveWorkspacePath(file.path)) {
          throw new Error("The checkpoint contains a sensitive path and cannot be restored.");
        }
        validateWorkspaceText(file.content);
        if (containsHighConfidenceSecret(file.content)) {
          throw new Error("The checkpoint contains a high-confidence credential pattern and cannot be restored.");
        }
        const target = workspaceFilePath(repository, file.path);
        return { ...file, target };
      });

      const sandbox = await ctx.getSandbox();
      const usage = await measureWorkspaceUsage(sandbox, repository);
      if (usage.fileCount !== 0) {
        throw new Error("The session workspace contains existing files. Refusing to overwrite or mix them with a checkpoint restore.");
      }
      const totalBytes = entries.reduce(
        (total, entry) => total + Buffer.byteLength(entry.content, "utf8"),
        0,
      );
      assertWorkspaceCapacity({
        usage,
        additionalBytes: totalBytes,
        additionalFiles: entries.length,
      });
      for (const entry of entries) {
        assertWorkspaceTrackingCapacity(repository, entry.path, entry.baseline !== null);
        const existing = await sandbox.readTextFile({
          path: entry.target.path,
          signal: ctx.abortSignal,
        });
        if (existing !== null) {
          throw new Error("A checkpoint target path already exists in the session workspace. Refusing to overwrite it.");
        }
      }

      let restoredBytes = 0;
      for (let index = 0; index < entries.length; index += 1) {
        if (index % 20 === 0) await operation.renewBeforeWrite();
        const entry = entries[index];
        if (!mutationStarted) {
          completeMutation = beginWorkspaceMutation(repository);
          mutationStarted = true;
        }
        await sandbox.writeTextFile({
          path: entry.target.path,
          content: entry.content,
          signal: ctx.abortSignal,
        });
        const verified = await sandbox.readTextFile({
          path: entry.target.path,
          signal: ctx.abortSignal,
        });
        if (verified !== entry.content) {
          throw new Error("A restored workspace file failed its read-back verification.");
        }
        registerWorkspaceFile(repository, entry.path, entry.baseline !== null);
        if (entry.baseline) {
          setWorkspaceBaseline(repository, entry.path, entry.baseline);
        }
        restoredBytes += Buffer.byteLength(entry.content, "utf8");
      }

      completeMutation?.();
      completeMutation = undefined;
      await operation.renewBeforeWrite();
      const result = {
        snapshotId: loaded.snapshot.id,
        repository,
        restoredFileCount: entries.length,
        restoredBytes,
        sourceCommit: loaded.snapshot.sourceCommit,
        checkpointRevision: loaded.snapshot.workspaceRevision,
        workspaceDatabaseRevisionAfterRestore: input.workspaceDatabaseRevision + 1,
        sessionWorkspaceRevisionAfterRestore: getWorkspaceRevision(repository).revision,
      };
      await operation.complete(result);
      return result;
    } catch (error) {
      if (!mutationStarted) {
        try {
          await operation.fail("workspace_restore_failed");
        } catch {
          // The durable operation record remains authoritative if the lease was lost.
        }
      }
      throw error;
    } finally {
      completeMutation?.();
    }
  },
});
