import {
  validateWorkspaceText,
  workspaceBaselineFilePath,
  workspaceFilePath,
} from "./workspace-path.js";

export interface StageRepositoryFileInput {
  repository: string;
  path: string;
  commitSha: string;
}

export interface RepositoryFileContent {
  content: string;
}

export interface StageRepositoryFileDependencies {
  readFile(repository: string, path: string, ref: string): Promise<RepositoryFileContent>;
  readWorkspaceFile(path: string): Promise<string | null>;
  writeFile(input: { path: string; content: string }): Promise<void>;
  assertCapacity(input: { additionalBytes: number; additionalFiles: number }): Promise<void>;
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
  baselineLocation: string;
}> {
  if (!/^[a-f0-9]{40}$/i.test(input.commitSha)) {
    throw new Error("Repository staging requires a full 40-character commit SHA.");
  }

  const target = workspaceFilePath(input.repository, input.path);
  const baseline = workspaceBaselineFilePath(input.repository, input.path);
  const source = await dependencies.readFile(target.repository, input.path, input.commitSha);
  const sizeBytes = validateWorkspaceText(source.content);

  const existingBaseline = await dependencies.readWorkspaceFile(baseline.path);
  const existingWorkingFile = await dependencies.readWorkspaceFile(target.path);
  if (existingBaseline === null && existingWorkingFile !== null) {
    throw new Error("A workspace file already exists without a protected baseline; refusing to overwrite it.");
  }
  if (existingBaseline !== null && existingBaseline !== source.content) {
    throw new Error("A different baseline already exists for this workspace file.");
  }
  if (existingWorkingFile !== null && existingWorkingFile !== existingBaseline) {
    throw new Error("Workspace file has local edits; refusing to overwrite them during restaging.");
  }

  const additionalFiles = Number(existingBaseline === null) + Number(existingWorkingFile === null);
  const additionalBytes = sizeBytes * additionalFiles;
  await dependencies.assertCapacity({ additionalBytes, additionalFiles });

  if (existingBaseline === null) {
    await dependencies.writeFile({ path: baseline.path, content: source.content });
  }
  await dependencies.writeFile({ path: target.path, content: source.content });

  return {
    repository: target.repository,
    path: input.path,
    commitSha: input.commitSha.toLowerCase(),
    sizeBytes,
    staged: true,
    location: target.path,
    baselineLocation: baseline.path,
  };
}
