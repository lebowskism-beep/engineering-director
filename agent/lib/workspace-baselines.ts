import { defineState } from "eve/context";
import {
  workspaceBaselineKey,
  type WorkspaceBaselineRecord,
} from "../../src/sandbox/workspace-baseline.js";

const MAX_TRACKED_BASELINES = 400;

export const workspaceBaselines = defineState<Record<string, WorkspaceBaselineRecord>>(
  "engineering-director.workspace-baselines",
  () => ({}),
);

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
