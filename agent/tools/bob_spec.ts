import { defineTool } from "eve/tools";
import { z } from "zod";
import { getHobbyExecutionProvider } from "../../src/sandbox/execution-provider.js";
import { runBobSpecInIsolatedSandbox } from "../../src/sandbox/isolated-bob.js";
import { workspaceFilePath } from "../../src/sandbox/workspace-path.js";
import { requireCallerWorkspaceRepository } from "../lib/workspace-operation.js";

export default defineTool({
  description: "Look up Bob's exact procedural modeling language reference for a named topic before writing advanced .pipe scripts. Uses a fresh one-vCPU, 2-GB, deny-all microVM and the pinned, checksum-verified Bob binary. This uses only the connected Vercel Hobby team's included sandbox allowance; it fails closed if the Hobby Preview gate is not enabled.",
  inputSchema: z.object({
    repository: z.string().min(1).max(300),
    topic: z.string().max(120).optional(),
  }),
  async execute({ repository, topic }, ctx) {
    const canonicalRepository = workspaceFilePath(repository, "README.md").repository;
    await requireCallerWorkspaceRepository(ctx, canonicalRepository);
    const provider = getHobbyExecutionProvider();
    return runBobSpecInIsolatedSandbox(
      { topic },
      { createSandbox: (options) => provider.create(options) },
      ctx.abortSignal,
    );
  },
});
