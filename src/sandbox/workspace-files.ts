export interface WorkspaceFileRecord {
  repository: string;
  path: string;
  hasBaseline: boolean;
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

export function getWorkspaceFileRecord(
  records: Record<string, WorkspaceFileRecord>,
  repository: string,
  path: string,
): WorkspaceFileRecord | undefined {
  return records[workspaceFileKey(repository, path)];
}

export function hasWorkspaceFile(
  records: Record<string, WorkspaceFileRecord>,
  repository: string,
  path: string,
): boolean {
  return Object.hasOwn(records, workspaceFileKey(repository, path));
}
