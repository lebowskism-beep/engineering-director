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
  const key = workspaceBaselineKey(repository, path);
  const record = readWorkspaceFileRecord(workspaceFileIndex.get(), repository, path);
  if (record && !record.hasBaseline) return undefined;
  return workspaceBaselines.get()[key];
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
        hasBaseline:
          hasBaseline ||
          existing?.hasBaseline === true ||
          Object.hasOwn(workspaceBaselines.get(), key),
      },
    };
  });
}

export function getWorkspaceFileRecord(
  repository: string,
  path: string,
): WorkspaceFileRecord | undefined {
  const record = readWorkspaceFileRecord(workspaceFileIndex.get(), repository, path);
  if (record) return record;
  if (Object.hasOwn(workspaceBaselines.get(), workspaceBaselineKey(repository, path))) {
    return { repository, path, hasBaseline: true };
  }
  return undefined;
}

export function isWorkspaceFileRegistered(repository: string, path: string): boolean {
  return (
    hasWorkspaceFileRecord(workspaceFileIndex.get(), repository, path) ||
    Object.hasOwn(workspaceBaselines.get(), workspaceBaselineKey(repository, path))
  );
}

export function listRegisteredWorkspaceFiles(repository: string): string[] {
  const paths = new Set(listWorkspaceFileRecords(workspaceFileIndex.get(), repository));
  for (const key of Object.keys(workspaceBaselines.get())) {
    try {
      const parsed: unknown = JSON.parse(key);
      if (
        Array.isArray(parsed) &&
        parsed.length === 2 &&
        parsed[0] === repository &&
        typeof parsed[1] === "string"
      ) {
        paths.add(parsed[1]);
      }
    } catch {
      // Ignore malformed legacy state keys; they are not valid workspace identities.
    }
  }
  return [...paths].sort();
}

/** Preflight both trusted indexes before an external sandbox write occurs. */
export function assertWorkspaceTrackingCapacity(
  repository: string,
  path: string,
  hasBaseline: boolean,
): void {
  const fileKey = workspaceFileKey(repository, path);
  const baselineKey = workspaceBaselineKey(repository, path);
  const files = workspaceFileIndex.get();
  const baselines = workspaceBaselines.get();
  if (!Object.hasOwn(files, fileKey) && Object.keys(files).length >= MAX_TRACKED_WORKSPACE_FILES) {
    throw new Error("The session has reached its 400-file workspace tracking limit.");
  }
  if (
    hasBaseline &&
    !Object.hasOwn(baselines, baselineKey) &&
    Object.keys(baselines).length >= MAX_TRACKED_BASELINES
  ) {
    throw new Error("The session has reached its 400-file baseline tracking limit.");
  }
}
