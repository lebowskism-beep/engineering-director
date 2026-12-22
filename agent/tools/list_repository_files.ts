import { defineTool } from "eve/tools";
import { z } from "zod";
import { listRepositoryFiles } from "../../src/github/github-readonly.js";

export default defineTool({
  description: "List files and folders in a GitHub repository directory. Read-only; returns at most 100 entries and does not execute code.",
  inputSchema: z.object({
    repository: z.string().min(1).max(300),
    path: z.string().max(500).optional().default(""),
    ref: z.string().min(1).max(255).optional(),
  }),
  execute({ repository, path, ref }) { return listRepositoryFiles(repository, path, ref); },
});
