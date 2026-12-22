import { defineTool } from "eve/tools";
import { z } from "zod";
import { readRepositoryFile } from "../../src/github/github-readonly.js";
import { stageRepositoryFile } from "../../src/sandbox/stage-repository-file.js";

export default defineTool({
  description: "Fetch one UTF-8 text file from a GitHub repository at an immutable commit SHA and stage it inside the isolated Eve session workspace. Public repositories need no token; private repositories use the optional read-only GITHUB_READ_TOKEN in the trusted runtime. The token is never sent to the sandbox.",
  inputSchema: z.object({
    repository: z.string().min(1).max(300),
    path: z.string().min(1).max(500),
    commitSha: z.string().regex(/^[a-f0-9]{40}$/i),
  }),
  async execute({ repository, path, commitSha }, ctx) {
    return stageRepositoryFile(
      { repository, path, commitSha },
      {
        readFile: readRepositoryFile,
        async writeFile(file) {
          const sandbox = await ctx.getSandbox();
          await sandbox.writeTextFile(file);
        },
      },
    );
  },
});
