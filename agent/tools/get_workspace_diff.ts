import { defineTool } from "eve/tools";
import { z } from "zod";
import {
  MAX_WORKSPACE_DIFF_BYTES,
  validateWorkspaceText,
  workspaceBaselineFilePath,
  workspaceFilePath,
} from "../../src/sandbox/workspace-path.js";

function shellQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

export default defineTool({
  description: "Compare a staged file with its protected original baseline and return a bounded unified diff. This is read-only and never writes to GitHub.",
  inputSchema: z.object({
    repository: z.string().min(1).max(300),
    path: z.string().min(1).max(500),
  }),
  async execute({ repository, path }, ctx) {
    const working = workspaceFilePath(repository, path);
    const baseline = workspaceBaselineFilePath(repository, path);
    const sandbox = await ctx.getSandbox();
    const originalContent = await sandbox.readTextFile({ path: baseline.path });
    const workingContent = await sandbox.readTextFile({ path: working.path });

    if (originalContent === null || workingContent === null) {
      throw new Error("The file must be staged from GitHub before a diff can be generated.");
    }
    validateWorkspaceText(originalContent);
    validateWorkspaceText(workingContent);

    const result = await sandbox.run({
      command: `diff -u -- ${shellQuote(baseline.path)} ${shellQuote(working.path)}`,
    });
    if (result.exitCode === 0) {
      return { repository: working.repository, path, changed: false, diff: "" };
    }
    if (result.exitCode !== 1) {
      throw new Error("Workspace diff failed. Check that the sandbox contains the staged files.");
    }
    if (Buffer.byteLength(result.stdout, "utf8") > MAX_WORKSPACE_DIFF_BYTES) {
      throw new Error("Workspace diff exceeds the 220 KB review limit.");
    }
    return {
      repository: working.repository,
      path,
      changed: true,
      diff: result.stdout,
    };
  },
});
