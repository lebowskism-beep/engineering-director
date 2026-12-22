import { defineState } from "eve/context";
import {
  workspaceBaselineKey,
  type WorkspaceBaselineRecord,
} from "../../src/sandbox/workspace-baseline.js";
import {
  getWorkspaceFileRecord as readWorkspaceFileRecord,
  hasWorkspaceFile as hasWorkspaceFileRecord,
  listWorkspaceFiles as listWorkspaceFileRecords,
  workspaceFileKey,
  type WorkspaceFileRecord,
} from "../../src/sandbox/workspace-files.js";

const MAX_TRACKED_BASELINES = 400;
const MAX_TRACKED_WORKSPACE_FILES = 400;

export const workspaceBaselines = defineState<Record<string, WorkspaceBaselineRecord>>(
  "engineering-director.workspace-baselines",
  () => ({}),
);

const workspaceFileIndex = defineState<Record<string, WorkspaceFileRecord>>(
  "engineering-director.workspace-file-index",
  () => ({}),
);

export function getWorkspaceBaseline(
  repository: string,
  path: string,
): WorkspaceBaselineRecord | undefined {
  const record = readWorkspaceFileRecord(workspaceFileIndex.get(), repository, path);
  if (!record?.hasBaseline) return undefined;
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

export function registerWorkspaceFile(
  repository: string,
  path: string,
  hasBaseline = false,
): void {
  const key = workspaceFileKey(repository, path);
  workspaceFileIndex.update((current) => {
    if (!Object.hasOwn(current, key) && Object.keys(current).length >= MAX_TRACKED_WORKSPACE_FILES) {
      throw new Error("The session has reached its 400-file workspace tracking limit.");
    }
    const existing = current[key];
    return {
      ...current,
      [key]: {
        repository,
        path,
        hasBaseline: hasBaseline || existing?.hasBaseline === true,
      },
    };
  });
}

export function getWorkspaceFileRecord(
  repository: string,
  path: string,
): WorkspaceFileRecord | undefined {
  return readWorkspaceFileRecord(workspaceFileIndex.get(), repository, path);
}

export function isWorkspaceFileRegistered(repository: string, path: string): boolean {
  return hasWorkspaceFileRecord(workspaceFileIndex.get(), repository, path);
}

export function listRegisteredWorkspaceFiles(repository: string): string[] {
  return listWorkspaceFileRecords(workspaceFileIndex.get(), repository);
}
