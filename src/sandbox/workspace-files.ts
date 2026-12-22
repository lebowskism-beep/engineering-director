export interface WorkspaceFileRecord {
  repository: string;
  path: string;
}

export function workspaceFileKey(repository: string, path: string): string {
  return JSON.stringify([repository, path]);
}

export function listWorkspaceFiles(
  records: Record<string, WorkspaceFileRecord>,
  repository: string,
): string[] {
  return Object.values(records)
    .filter((record) => record.repository === repository)
    .map((record) => record.path)
    .sort();
}

export function hasWorkspaceFile(
  records: Record<string, WorkspaceFileRecord>,
  repository: string,
  path: string,
): boolean {
  return Object.hasOwn(records, workspaceFileKey(repository, path));
}
