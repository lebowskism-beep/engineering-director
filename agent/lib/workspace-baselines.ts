import { defineState } from "eve/context";

export interface WorkspaceBaselineRecord {
  commitSha: string;
  sha256: string;
  sizeBytes: number;
}

const MAX_TRACKED_BASELINES = 400;

export const workspaceBaselines = defineState<Record<string, WorkspaceBaselineRecord>>(
  "engineering-director.workspace-baselines",
  () => ({}),
);

export function workspaceBaselineKey(repository: string, path: string): string {
  return JSON.stringify([repository, path]);
}

export function getWorkspaceBaseline(
  repository: string,
  path: string,
): WorkspaceBaselineRecord | undefined {
  return workspaceBaselines.get()[workspaceBaselineKey(repository, path)];
}

export function setWorkspaceBaseline(
  repository: string,
  path: string,
  record: WorkspaceBaselineRecord,
): void {
  const key = workspaceBaselineKey(repository, path);
  workspaceBaselines.update((current) => {
    if (!Object.hasOwn(current, key) && Object.keys(current).length >= MAX_TRACKED_BASELINES) {
      throw new Error("The session has reached its 400-file baseline tracking limit.");
    }
    return { ...current, [key]: record };
  });
}
