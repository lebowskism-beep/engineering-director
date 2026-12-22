import { defineTool } from "eve/tools";
import { z } from "zod";
import { readRepositoryFile } from "../../src/github/github-readonly.js";
import { getWorkspaceDiff } from "../../src/sandbox/workspace-diff.js";
import { workspaceFilePath } from "../../src/sandbox/workspace-path.js";
import {
  getWorkspaceBaseline,
  isWorkspaceFileRegistered,
} from "../lib/workspace-baselines.js";

export default defineTool({
  description: "Compare a staged file with its original GitHub version fetched again at the immutable commit SHA recorded in trusted Eve session state. The baseline is never stored in the executable workspace. This is read-only and never writes to GitHub.",
  inputSchema: z.object({
    repository: z.string().min(1).max(300),
    path: z.string().min(1).max(500),
  }),
  async execute({ repository, path }, ctx) {
    const target = workspaceFilePath(repository, path);
    if (!isWorkspaceFileRegistered(target.repository, path)) {
      throw new Error("The file must be staged or created in the workspace before a diff can be generated.");
    }
    const baseline = getWorkspaceBaseline(target.repository, path) ?? null;

    const sandbox = await ctx.getSandbox();
    return getWorkspaceDiff(
      { repository: target.repository, path, baseline },
      {
        readFile: readRepositoryFile,
        readWorkspaceFile: async (filePath) => await sandbox.readTextFile({ path: filePath }),
        run: async (command) => sandbox.run({ command }),
      },
    );
  },
});
