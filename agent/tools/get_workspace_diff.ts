import { defineTool } from "eve/tools";
import { z } from "zod";
import { readRepositoryFile } from "../../src/github/github-readonly.js";
import { getWorkspaceDiff } from "../../src/sandbox/workspace-diff.js";
import { workspaceFilePath } from "../../src/sandbox/workspace-path.js";
import { requireWorkspaceRepository } from "../../src/auth/tenant-caller.js";
import {
  getWorkspaceBaseline,
  getWorkspaceFileRecord,
} from "../lib/workspace-baselines.js";

export default defineTool({
  description: "Compare a staged file with its original GitHub version fetched again at the immutable commit SHA recorded in trusted Eve session state. The baseline is never stored in the executable workspace. This is read-only and never writes to GitHub.",
  inputSchema: z.object({
    repository: z.string().min(1).max(300),
    path: z.string().min(1).max(500),
  }),
  async execute({ repository, path }, ctx) {
    const caller = requireWorkspaceRepository(ctx, repository);
    const target = workspaceFilePath(caller.repositoryUrl, path);
    const fileRecord = getWorkspaceFileRecord(target.repository, path);
    if (!fileRecord) {
      throw new Error("The file must be staged or created in the workspace before a diff can be generated.");
    }
    const storedBaseline = getWorkspaceBaseline(target.repository, path);
    if (fileRecord.hasBaseline && !storedBaseline) {
      throw new Error("Trusted baseline metadata is missing for a baseline-backed workspace file.");
    }
    const baseline = fileRecord.hasBaseline ? storedBaseline : undefined;
    const baselineForDiff = baseline ?? null;

    const sandbox = await ctx.getSandbox();
    return getWorkspaceDiff(
      { repository: target.repository, path, baseline: baselineForDiff },
      {
        readFile: readRepositoryFile,
        readWorkspaceFile: async (filePath) => await sandbox.readTextFile({ path: filePath }),
        run: async (command) => sandbox.run({ command }),
      },
    );
  },
});
