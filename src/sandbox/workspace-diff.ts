import { createHash } from "node:crypto";
import {
  MAX_WORKSPACE_DIFF_BYTES,
  validateWorkspaceText,
  workspaceFilePath,
} from "./workspace-path.js";
import type { WorkspaceBaselineRecord } from "./workspace-baseline.js";

export interface WorkspaceBaselineSource {
  repository: string;
  path: string;
  ref: string | null;
  sizeBytes: number;
  content: string;
}

export interface WorkspaceDiffDependencies {
  readFile(repository: string, path: string, ref: string): Promise<WorkspaceBaselineSource>;
  readWorkspaceFile(path: string): Promise<string | null>;
  run(command: string): Promise<{ exitCode: number; stdout: string; stderr: string }>;
}

function shellQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

function verifyBaseline(
  source: WorkspaceBaselineSource,
  repository: string,
  path: string,
  baseline: WorkspaceBaselineRecord,
): void {
  if (
    source.repository !== repository ||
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
}

export async function getWorkspaceDiff(
  input: {
    repository: string;
    path: string;
    baseline: WorkspaceBaselineRecord | null;
  },
  dependencies: WorkspaceDiffDependencies,
): Promise<{ repository: string; path: string; changed: boolean; diff: string }> {
  const working = workspaceFilePath(input.repository, input.path);
  let command: string;

  if (input.baseline === null) {
    const emptyLabel = "(new file)";
    const workingLabel = `${input.path} (workspace)`;
    command = [
      "diff -u --label ",
      shellQuote(emptyLabel),
      " --label ",
      shellQuote(workingLabel),
      " /dev/null ",
      shellQuote(working.path),
    ].join("");
  } else {
    const baseline = input.baseline;
    if (
      !/^[a-f0-9]{40}$/.test(baseline.commitSha) ||
      !/^[a-f0-9]{64}$/.test(baseline.sha256) ||
      !Number.isSafeInteger(baseline.sizeBytes) ||
      baseline.sizeBytes < 0
    ) {
      throw new Error("Trusted workspace baseline metadata is malformed.");
    }

    const source = await dependencies.readFile(working.repository, input.path, baseline.commitSha);
    verifyBaseline(source, working.repository, input.path, baseline);
    const baselineLabel = `${input.path} (baseline ${baseline.commitSha.slice(0, 7)})`;
    const workingLabel = `${input.path} (workspace)`;
    command = [
      "printf '%s' ",
      shellQuote(source.content),
      " | diff -u --label ",
      shellQuote(baselineLabel),
      " --label ",
      shellQuote(workingLabel),
      " - ",
      shellQuote(working.path),
    ].join("");
  }

  const workingContent = await dependencies.readWorkspaceFile(working.path);
  if (workingContent === null) {
    throw new Error("The staged workspace file is missing.");
  }
  validateWorkspaceText(workingContent);

  const result = await dependencies.run(command);
  if (result.exitCode === 0) {
    return { repository: working.repository, path: input.path, changed: false, diff: "" };
  }
  if (result.exitCode !== 1) {
    throw new Error("Workspace diff failed. Check that the sandbox contains the staged file.");
  }
  if (Buffer.byteLength(result.stdout, "utf8") > MAX_WORKSPACE_DIFF_BYTES) {
    throw new Error("Workspace diff exceeds the 220 KB review limit.");
  }
  return {
    repository: working.repository,
    path: input.path,
    changed: true,
    diff: result.stdout,
  };
}
