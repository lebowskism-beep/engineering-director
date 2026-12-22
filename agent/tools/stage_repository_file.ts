import { defineTool } from "eve/tools";
import { beginWorkspaceMutation } from "../lib/workspace-revisions.js";
import { beginWorkspaceOperation } from "../lib/workspace-operation.js";
import { requireWorkspaceRepository } from "../../src/auth/tenant-caller.js";
import { workspaceFilePath } from "../../src/sandbox/workspace-path.js";
import { z } from "zod";
import { readRepositoryFile } from "../../src/github/github-readonly.js";
import {
  getWorkspaceBaseline,
  registerWorkspaceFile,
  assertWorkspaceTrackingCapacity,
  setWorkspaceBaseline,
} from "../lib/workspace-baselines.js";
import {
  assertWorkspaceCapacity,
  measureWorkspaceUsage,
} from "../../src/sandbox/workspace-usage.js";
import { stageRepositoryFile } from "../../src/sandbox/stage-repository-file.js";

export default defineTool({
  description: "Fetch one UTF-8 text file from a GitHub repository at an immutable commit SHA and stage it inside the Eve session workspace. Enforces aggregate workspace storage and file-count limits. The original baseline is recorded as a SHA-256 digest and immutable commit reference in trusted Eve session state, never as a file accessible to project code. Public repositories need no token; private repositories use the optional read-only GITHUB_READ_TOKEN in the trusted runtime. The token is never sent to the sandbox.",
  inputSchema: z.object({
    repository: z.string().min(1).max(300),
    path: z.string().min(1).max(500),
    commitSha: z.string().regex(/^[a-f0-9]{40}$/i),
  }),
  async execute({ repository, path, commitSha }, ctx) {
    const canonicalRepository = workspaceFilePath(repository, path).repository;
    requireWorkspaceRepository(ctx, canonicalRepository);
    const finishMutation = beginWorkspaceMutation(canonicalRepository);
    let operation: Awaited<ReturnType<typeof beginWorkspaceOperation>> | undefined;
    try {
      operation = await beginWorkspaceOperation(ctx, "stage_repository_file", canonicalRepository, {
        repository: canonicalRepository,
        path,
        commitSha: commitSha.toLowerCase(),
      });
      if (operation.status === "replay") {
        return operation.result as {
          repository: string;
          path: string;
          commitSha: string;
          sizeBytes: number;
          staged: true;
          location: string;
        };
      }
      const claimedOperation = operation;
      const result = await stageRepositoryFile(
        { repository: canonicalRepository, path, commitSha },
        {
          readFile: readRepositoryFile,
          async readWorkspaceFile(filePath) {
            const sandbox = await ctx.getSandbox();
            return sandbox.readTextFile({ path: filePath });
          },
          async writeFile(file) {
            await claimedOperation.renewBeforeWrite();
            const sandbox = await ctx.getSandbox();
            await sandbox.writeTextFile(file);
          },
          getBaseline: getWorkspaceBaseline,
          setBaseline: setWorkspaceBaseline,
          registerWorkspaceFile,
          assertTrackingCapacity: ({ repository: targetRepository, path: targetPath, hasBaseline }) =>
            assertWorkspaceTrackingCapacity(targetRepository, targetPath, hasBaseline),
          async assertCapacity({ additionalBytes, additionalFiles }) {
            const sandbox = await ctx.getSandbox();
            const usage = await measureWorkspaceUsage(sandbox, canonicalRepository);
            assertWorkspaceCapacity({ usage, additionalBytes, additionalFiles });
          },
        },
      );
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
