import {
  validateWorkspaceText,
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
  writeFile(input: { path: string; content: string }): Promise<void>;
}

export async function stageRepositoryFile(
  input: StageRepositoryFileInput,
  dependencies: StageRepositoryFileDependencies,
): Promise<{ repository: string; path: string; commitSha: string; sizeBytes: number; staged: true; location: string }> {
  if (!/^[a-f0-9]{40}$/i.test(input.commitSha)) {
    throw new Error("Repository staging requires a full 40-character commit SHA.");
  }

  const target = workspaceFilePath(input.repository, input.path);
  const source = await dependencies.readFile(target.repository, input.path, input.commitSha);
  const sizeBytes = validateWorkspaceText(source.content);
  await dependencies.writeFile({ path: target.path, content: source.content });

  return {
    repository: target.repository,
    path: input.path,
    commitSha: input.commitSha.toLowerCase(),
    sizeBytes,
    staged: true,
    location: target.path,
  };
}
