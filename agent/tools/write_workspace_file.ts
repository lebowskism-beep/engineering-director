import { defineTool } from "eve/tools";
import { z } from "zod";
import {
  validateWorkspaceText,
  workspaceFilePath,
} from "../../src/sandbox/workspace-path.js";

export default defineTool({
  description: "Write a bounded UTF-8 text file inside the isolated session workspace for a validated GitHub repository. This never writes to GitHub or the host filesystem.",
  inputSchema: z.object({
    repository: z.string().min(1).max(300),
    path: z.string().min(1).max(500),
    content: z.string().max(100_000),
  }),
  async execute({ repository, path, content }, ctx) {
    const target = workspaceFilePath(repository, path);
    const sizeBytes = validateWorkspaceText(content);
    const sandbox = await ctx.getSandbox();
    await sandbox.writeTextFile({ path: target.path, content });
    return {
      repository: target.repository,
      path,
      sizeBytes,
      written: true,
      location: target.path,
    };
  },
});
