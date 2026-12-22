import { defineTool } from "eve/tools";
import { z } from "zod";
import { MAX_WORKSPACE_FILE_BYTES, workspaceFilePath } from "../../src/sandbox/workspace-path.js";
import { requireWorkspaceRepository } from "../../src/auth/tenant-caller.js";
import { validateStaticWorkspaceFile } from "../../src/sandbox/static-validation.js";

export default defineTool({
  description: "Run a bounded static syntax check on one staged workspace file. Supports JavaScript, TypeScript, and JSON. This does not execute project code, install dependencies, or claim that a project build or test suite passes.",
  inputSchema: z.object({
    repository: z.string().min(1).max(300),
    path: z.string().min(1).max(500),
  }),
  async execute({ repository, path }, ctx) {
    const caller = requireWorkspaceRepository(ctx, repository);
    const target = workspaceFilePath(caller.repositoryUrl, path);
    const sandbox = await ctx.getSandbox();
    const content = await sandbox.readTextFile({ path: target.path });
    if (content === null) {
      throw new Error("Workspace file was not found. Stage it before validation.");
    }
    if (Buffer.byteLength(content, "utf8") > MAX_WORKSPACE_FILE_BYTES) {
      throw new Error("Workspace text files are limited to 100 KB.");
    }
    const result = validateStaticWorkspaceFile(path, content);
    return {
      repository: target.repository,
      ...result,
      note: result.status === "unsupported"
        ? "No static validator is available for this file type."
        : "Static syntax validation only. This is not a typecheck, build, or test run.",
    };
  },
});
