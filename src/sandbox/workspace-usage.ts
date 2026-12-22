import { workspaceFilePath } from "./workspace-path.js";

export const MAX_WORKSPACE_TOTAL_BYTES = 20_000_000;
export const MAX_WORKSPACE_FILES = 400;

export interface WorkspaceUsage {
  totalBytes: number;
  fileCount: number;
}

export interface WorkspaceUsageSandbox {
  run(input: { command: string }): PromiseLike<{
    exitCode: number;
    stdout: string;
    stderr: string;
  }>;
}

function shellQuote(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

export async function measureWorkspaceUsage(
  sandbox: WorkspaceUsageSandbox,
  repository: string,
): Promise<WorkspaceUsage> {
  const probe = workspaceFilePath(repository, ".quota-probe");
  const root = probe.path.slice(0, probe.path.lastIndexOf("/"));
  const quotedRoot = shellQuote(root);
  const result = await sandbox.run({
    command: "mkdir -p -- " + quotedRoot + " && du -sb -- " + quotedRoot +
      " && find " + quotedRoot + " -type f | wc -l",
  });

  if (result.exitCode !== 0) {
    throw new Error("Could not safely measure workspace usage; refusing the write.");
  }

  const lines = result.stdout.trim().split(/\r?\n/);
  if (lines.length !== 2) {
    throw new Error("Workspace usage measurement returned an invalid result.");
  }
  const bytesMatch = lines[0].match(/^(\d+)\s+/);
  const fileCount = Number(lines[1].trim());
  const totalBytes = bytesMatch ? Number(bytesMatch[1]) : Number.NaN;
  if (!Number.isSafeInteger(totalBytes) || totalBytes < 0 ||
      !Number.isSafeInteger(fileCount) || fileCount < 0) {
    throw new Error("Workspace usage measurement returned invalid totals.");
  }
  return { totalBytes, fileCount };
}

export function assertWorkspaceCapacity(input: {
  usage: WorkspaceUsage;
  additionalBytes: number;
  additionalFiles: number;
}): void {
  const projectedBytes = input.usage.totalBytes + input.additionalBytes;
  const projectedFiles = input.usage.fileCount + input.additionalFiles;
  if (projectedBytes > MAX_WORKSPACE_TOTAL_BYTES) {
    throw new Error("Workspace storage limit reached (20 MB per repository workspace).");
  }
  if (projectedFiles > MAX_WORKSPACE_FILES) {
    throw new Error("Workspace file limit reached (400 files per repository workspace).");
  }
}
