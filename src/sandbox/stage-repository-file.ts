import { createHash } from "node:crypto";
import type { WorkspaceBaselineRecord } from "./workspace-baseline.js";
import { validateWorkspaceText, workspaceFilePath } from "./workspace-path.js";

export interface StageRepositoryFileInput {
  repository: string;
  path: string;
  commitSha: string;
}

export interface RepositoryFileContent {
  repository: string;
  path: string;
  ref: string | null;
  sizeBytes: number;
  content: string;
}

export interface StageRepositoryFileDependencies {
  readFile(repository: string, path: string, ref: string): Promise<RepositoryFileContent>;
  readWorkspaceFile(path: string): Promise<string | null>;
  writeFile(input: { path: string; content: string }): Promise<void>;
  getBaseline(repository: string, path: string): WorkspaceBaselineRecord | undefined;
  setBaseline(repository: string, path: string, record: WorkspaceBaselineRecord): void;
  registerWorkspaceFile(repository: string, path: string, hasBaseline?: boolean): void;
  assertCapacity(input: { additionalBytes: number; additionalFiles: number }): Promise<void>;
  assertTrackingCapacity?(input: { repository: string; path: string; hasBaseline: boolean }): void;
}

function verifySource(
  source: RepositoryFileContent,
  repository: string,
  path: string,
  commitSha: string,
): number {
  if (
    source.repository !== repository ||
    source.path !== path ||
    source.ref?.toLowerCase() !== commitSha
  ) {
    throw new Error("GitHub did not return the requested file from the immutable commit.");
  }
  const sizeBytes = validateWorkspaceText(source.content);
  if (source.sizeBytes !== sizeBytes) {
    throw new Error("GitHub file size metadata did not match the returned content.");
  }
  return sizeBytes;
}

function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export async function stageRepositoryFile(
  input: StageRepositoryFileInput,
  dependencies: StageRepositoryFileDependencies,
): Promise<{
  repository: string;
  path: string;
  commitSha: string;
  sizeBytes: number;
  staged: true;
  location: string;
}> {
  if (!/^[a-f0-9]{40}$/i.test(input.commitSha)) {
    throw new Error("Repository staging requires a full 40-character commit SHA.");
  }

  const target = workspaceFilePath(input.repository, input.path);
  const commitSha = input.commitSha.toLowerCase();
  const source = await dependencies.readFile(target.repository, input.path, commitSha);
  const sizeBytes = verifySource(source, target.repository, input.path, commitSha);
  const existingWorkingFile = await dependencies.readWorkspaceFile(target.path);
  const priorBaseline = dependencies.getBaseline(target.repository, input.path);

  if (priorBaseline) {
    if (
      !/^[a-f0-9]{40}$/.test(priorBaseline.commitSha) ||
      !/^[a-f0-9]{64}$/.test(priorBaseline.sha256) ||
      !Number.isSafeInteger(priorBaseline.sizeBytes) ||
      priorBaseline.sizeBytes < 0
    ) {
      throw new Error("Trusted workspace baseline metadata is malformed.");
    }

    const previousSource = await dependencies.readFile(
      target.repository,
      input.path,
      priorBaseline.commitSha,
    );
    const previousSize = verifySource(
      previousSource,
      target.repository,
      input.path,
      priorBaseline.commitSha,
    );
    if (
      previousSize !== priorBaseline.sizeBytes ||
      sha256(previousSource.content) !== priorBaseline.sha256
    ) {
      throw new Error("The immutable GitHub baseline no longer matches trusted session metadata.");
    }
    if (existingWorkingFile !== null && existingWorkingFile !== previousSource.content) {
      throw new Error("Workspace file has local edits; refusing to overwrite them during restaging.");
    }
  } else if (existingWorkingFile !== null && existingWorkingFile !== source.content) {
    throw new Error("A workspace file already exists without trusted baseline metadata; refusing to overwrite it.");
  }

  const existingSize = existingWorkingFile === null
    ? 0
    : Buffer.byteLength(existingWorkingFile, "utf8");
  const additionalFiles = Number(existingWorkingFile === null);
  const additionalBytes = Math.max(0, sizeBytes - existingSize);
  await dependencies.assertCapacity({ additionalBytes, additionalFiles });
  dependencies.assertTrackingCapacity?.({
    repository: target.repository,
    path: input.path,
    hasBaseline: true,
  });

  await dependencies.writeFile({ path: target.path, content: source.content });
  dependencies.setBaseline(target.repository, input.path, {
    commitSha,
    sha256: sha256(source.content),
    sizeBytes,
  });
  dependencies.registerWorkspaceFile(target.repository, input.path, true);

  return {
    repository: target.repository,
    path: input.path,
    commitSha,
    sizeBytes,
    staged: true,
    location: target.path,
  };
}
