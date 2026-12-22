import { createHash } from "node:crypto";
import { defineTool } from "eve/tools";
import { z } from "zod";
import { readRepositoryFile } from "../../src/github/github-readonly.js";
import {
  MAX_WORKSPACE_DIFF_BYTES,
  validateWorkspaceText,
  workspaceFilePath,
} from "../../src/sandbox/workspace-path.js";
import { getWorkspaceBaseline } from "../lib/workspace-baselines.js";

function shellQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

export default defineTool({
  description: "Compare a staged file with its original GitHub version fetched again at the immutable commit SHA recorded in trusted Eve session state. The baseline is never stored in the executable workspace. This is read-only and never writes to GitHub.",
  inputSchema: z.object({
    repository: z.string().min(1).max(300),
    path: z.string().min(1).max(500),
  }),
  async execute({ repository, path }, ctx) {
    const working = workspaceFilePath(repository, path);
    const baseline = getWorkspaceBaseline(working.repository, path);
    if (!baseline) {
      throw new Error("The file must be staged with a trusted baseline before a diff can be generated.");
    }
    if (
      !/^[a-f0-9]{40}$/.test(baseline.commitSha) ||
      !/^[a-f0-9]{64}$/.test(baseline.sha256) ||
      !Number.isSafeInteger(baseline.sizeBytes) ||
      baseline.sizeBytes < 0
    ) {
      throw new Error("Trusted workspace baseline metadata is malformed.");
    }

    const source = await readRepositoryFile(working.repository, path, baseline.commitSha);
    if (
      source.repository !== working.repository ||
      source.path !== path ||
      source.ref?.toLowerCase() !== baseline.commitSha
    ) {
      throw new Error("GitHub did not return the original file from its recorded immutable commit.");
    }
    const baselineSize = validateWorkspaceText(source.content);
    if (
      baselineSize !== source.sizeBytes ||
      baselineSize !== baseline.sizeBytes ||
      createHash("sha256").update(source.content, "utf8").digest("hex") !== baseline.sha256
    ) {
      throw new Error("The GitHub baseline no longer matches trusted session metadata.");
    }

    const sandbox = await ctx.getSandbox();
    const workingContent = await sandbox.readTextFile({ path: working.path });
    if (workingContent === null) {
      throw new Error("The staged workspace file is missing.");
    }
    validateWorkspaceText(workingContent);

    const baselineLabel = `${path} (baseline ${baseline.commitSha.slice(0, 7)})`;
    const workingLabel = `${path} (workspace)`;
    const command = [
      "printf '%s' ",
      shellQuote(source.content),
      " | diff -u --label ",
      shellQuote(baselineLabel),
      " --label ",
      shellQuote(workingLabel),
      " - ",
      shellQuote(working.path),
    ].join("");
    const result = await sandbox.run({ command });

    if (result.exitCode === 0) {
      return { repository: working.repository, path, changed: false, diff: "" };
    }
    if (result.exitCode !== 1) {
      throw new Error("Workspace diff failed. Check that the sandbox contains the staged file.");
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
