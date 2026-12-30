import { defineTool } from "eve/tools";
import { authorizeExternalAgentRepositoryRead } from "../lib/external-agent-repository-access.js";
import { z } from "zod";
import { listRepositoryFiles } from "../../src/github/github-readonly.js";
import {
  classifyToolFailure,
  logSafeToolFailure,
} from "../../src/diagnostics/tool-failure.js";

export default defineTool({
  description: "List files and folders in a GitHub repository directory. Read-only; returns at most 100 entries and does not execute code.",
  inputSchema: z.object({
    repository: z.string().min(1).max(300),
    path: z.string().max(500).optional().default(""),
    ref: z.string().min(1).max(255).optional(),
  }),
  async execute({ repository, path, ref }, ctx) {
    await authorizeExternalAgentRepositoryRead(ctx, repository);
    try {
      return await listRepositoryFiles(repository, path, ref);
    } catch (error) {
      logSafeToolFailure(
        "list_repository_files",
        classifyToolFailure("list_repository_files", error),
      );
      throw error;
    }
  },
});
