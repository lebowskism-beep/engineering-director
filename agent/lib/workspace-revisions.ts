import { defineState } from "eve/context";

interface WorkspaceRevisionRecord {
  revision: number;
  activeMutations: number;
}

const workspaceRevisions = defineState<Record<string, WorkspaceRevisionRecord>>(
  "engineering-director.workspace-revisions",
  () => ({}),
);

function readRecord(repository: string): WorkspaceRevisionRecord {
  return workspaceRevisions.get()[repository] ?? { revision: 0, activeMutations: 0 };
}

export function getWorkspaceRevision(repository: string): WorkspaceRevisionRecord {
  return { ...readRecord(repository) };
}

/**
 * Marks a workspace mutation before any asynchronous work begins.
 * The returned completion function must be called from finally.
 */
export function beginWorkspaceMutation(repository: string): () => void {
  workspaceRevisions.update((current) => {
    const previous = current[repository] ?? { revision: 0, activeMutations: 0 };
    return {
      ...current,
      [repository]: {
        revision: previous.revision + 1,
        activeMutations: previous.activeMutations + 1,
      },
    };
  });

  let completed = false;
  return () => {
    if (completed) return;
    completed = true;
    workspaceRevisions.update((current) => {
      const previous = current[repository] ?? { revision: 0, activeMutations: 0 };
      return {
        ...current,
        [repository]: {
          revision: previous.revision + 1,
          activeMutations: Math.max(0, previous.activeMutations - 1),
        },
      };
    });
  };
}

export function isWorkspaceRevisionCurrent(
  repository: string,
  expectedRevision: number,
): boolean {
  const current = readRecord(repository);
  return current.activeMutations === 0 && current.revision === expectedRevision;
}
