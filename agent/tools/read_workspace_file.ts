import { defineTool } from "eve/tools";
import { z } from "zod";
import {
  MAX_WORKSPACE_FILE_BYTES,
  workspaceFilePath,
} from "../../src/sandbox/workspace-path.js";
import { requireWorkspaceRepository } from "../../src/auth/tenant-caller.js";

export default defineTool({
  description: "Read a UTF-8 text file from the isolated session workspace for a validated GitHub repository. Reads at most 100 KB and never accesses the host filesystem.",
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
      throw new Error("Workspace file was not found.");
    }
    const sizeBytes = Buffer.byteLength(content, "utf8");
    if (sizeBytes > MAX_WORKSPACE_FILE_BYTES) {
      throw new Error("Workspace text files are limited to 100 KB.");
    }
    if (content.includes("\0")) {
      throw new Error("Workspace file is not valid UTF-8 text.");
    }
    return {
      repository: target.repository,
      path,
      sizeBytes,
      content,
    };
  },
});
