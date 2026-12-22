import { defineTool } from "eve/tools";
import { beginWorkspaceMutation } from "../lib/workspace-revisions.js";
import { beginWorkspaceOperation } from "../lib/workspace-operation.js";
import { requireWorkspaceRepository } from "../../src/auth/tenant-caller.js";
import { z } from "zod";
import {
  assertWorkspaceCapacity,
  measureWorkspaceUsage,
} from "../../src/sandbox/workspace-usage.js";
import {
  isWorkspaceFileRegistered,
  registerWorkspaceFile,
} from "../lib/workspace-baselines.js";
import {
  validateWorkspaceText,
  workspaceFilePath,
} from "../../src/sandbox/workspace-path.js";

export default defineTool({
  description: "Write a bounded UTF-8 text file inside the isolated session workspace for a validated GitHub repository. Enforces aggregate workspace storage and file-count limits. This never writes to GitHub or the host filesystem.",
  inputSchema: z.object({
    repository: z.string().min(1).max(300),
    path: z.string().min(1).max(500),
    content: z.string().max(100_000),
  }),
  async execute({ repository, path, content }, ctx) {
    const target = workspaceFilePath(repository, path);
    requireWorkspaceRepository(ctx, target.repository);
    const finishMutation = beginWorkspaceMutation(target.repository);
    let operation: Awaited<ReturnType<typeof beginWorkspaceOperation>> | undefined;
    try {
      operation = await beginWorkspaceOperation(ctx, "write_workspace_file", target.repository, {
        repository: target.repository,
        path,
        content,
      });
      if (operation.status === "replay") {
        return operation.result as {
          repository: string;
          path: string;
          sizeBytes: number;
          written: true;
          location: string;
        };
      }
      const claimedOperation = operation;

      const sizeBytes = validateWorkspaceText(content);
      const sandbox = await ctx.getSandbox();
      const existing = await sandbox.readTextFile({ path: target.path });
      const registered = isWorkspaceFileRegistered(target.repository, path);
      if (existing !== null && !registered) {
        throw new Error("Refusing to overwrite an untracked workspace file.");
      }
      const existingSizeBytes = existing === null ? 0 : Buffer.byteLength(existing, "utf8");
      const usage = await measureWorkspaceUsage(sandbox, target.repository);
      assertWorkspaceCapacity({
        usage: {
          totalBytes: usage.totalBytes - existingSizeBytes,
          fileCount: usage.fileCount,
        },
        additionalBytes: sizeBytes,
        additionalFiles: existing === null ? 1 : 0,
      });
      if (!registered) {
        registerWorkspaceFile(target.repository, path);
      }
      await claimedOperation.renewBeforeWrite();
      await sandbox.writeTextFile({ path: target.path, content });
      const result = {
        repository: target.repository,
        path,
        sizeBytes,
        written: true as const,
        location: target.path,
      };
      await claimedOperation.complete(result);
      return result;
    } catch (error) {
      if (operation?.status === "claimed") {
        try {
          await operation.fail("workspace_mutation_failed");
        } catch {
          // A lost lease or database outage is surfaced by the original error.
        }
      }
      throw error;
    } finally {
      finishMutation();
    }
  },
});
