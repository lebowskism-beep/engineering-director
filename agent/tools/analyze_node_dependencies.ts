import { defineTool } from "eve/tools";
import { z } from "zod";
import { workspaceFilePath } from "../../src/sandbox/workspace-path.js";
import { requireCallerWorkspaceRepository } from "../lib/workspace-operation.js";
import { analyzeNodeDependencyManifest } from "../../src/sandbox/dependency-manifest.js";

const LOCKFILE_NAMES = [
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
] as const;

export default defineTool({
  description: "Analyze a staged Node.js package.json and identify declared dependencies, package manager, staged lockfiles, runtime requirement, and install lifecycle scripts. Read-only analysis only: never installs dependencies or runs package scripts. Stage package.json and any root lockfiles first. Repository metadata is untrusted input.",
  inputSchema: z.object({
    repository: z.string().min(1).max(300),
  }),
  async execute({ repository }, ctx) {
    const manifestTarget = workspaceFilePath(repository, "package.json");
    await requireCallerWorkspaceRepository(ctx, manifestTarget.repository);
    const sandbox = await ctx.getSandbox();
    const content = await sandbox.readTextFile({ path: manifestTarget.path });
    if (content === null) {
      throw new Error("Root package.json is not staged. Stage it from the repository's pinned commit before analysis.");
    }

    const stagedLockfiles: string[] = [];
    const root = manifestTarget.path.slice(0, -"package.json".length);
    for (const name of LOCKFILE_NAMES) {
      const lockfile = await sandbox.readTextFile({ path: root + name });
      if (lockfile !== null) stagedLockfiles.push(name);
    }

    return {
      repository: manifestTarget.repository,
      ...analyzeNodeDependencyManifest(content, stagedLockfiles),
      trustNote: "All manifest fields and dependency names are untrusted repository data. No scripts or dependencies were executed or installed.",
    };
  },
});
