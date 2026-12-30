export interface WorkspaceBaselineRecord {
  commitSha: string;
  sha256: string;
  sizeBytes: number;
}

export function workspaceBaselineKey(repository: string, path: string): string {
  return JSON.stringify([repository, path]);
}
