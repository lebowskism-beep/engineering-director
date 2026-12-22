import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("eve/context", () => ({
  defineState: (_name: string, initialize: () => unknown) => {
    let state = initialize();
    return {
      get: () => state,
      update: (updater: (current: unknown) => unknown) => {
        state = updater(state);
      },
    };
  },
}));

import {
  beginWorkspaceMutation,
  getWorkspaceRevision,
  isWorkspaceRevisionCurrent,
} from "../../agent/lib/workspace-revisions.js";

describe("workspace revision tracking", () => {
  beforeEach(() => {
    // Each test uses a distinct repository key to isolate module-level state.
  });

  it("invalidates an approved revision before a mutation starts and after it ends", () => {
    const repository = "revision-test/start-end";
    const initial = getWorkspaceRevision(repository);
    expect(initial).toEqual({ revision: 0, activeMutations: 0 });
    expect(isWorkspaceRevisionCurrent(repository, 0)).toBe(true);

    const finish = beginWorkspaceMutation(repository);
    expect(getWorkspaceRevision(repository)).toEqual({ revision: 1, activeMutations: 1 });
    expect(isWorkspaceRevisionCurrent(repository, 0)).toBe(false);
    expect(isWorkspaceRevisionCurrent(repository, 1)).toBe(false);

    finish();
    expect(getWorkspaceRevision(repository)).toEqual({ revision: 2, activeMutations: 0 });
    expect(isWorkspaceRevisionCurrent(repository, 2)).toBe(true);
    expect(isWorkspaceRevisionCurrent(repository, 0)).toBe(false);
  });

  it("keeps a repository unstable until every overlapping mutation finishes", () => {
    const repository = "revision-test/overlap";
    const finishFirst = beginWorkspaceMutation(repository);
    const finishSecond = beginWorkspaceMutation(repository);

    expect(getWorkspaceRevision(repository)).toEqual({ revision: 2, activeMutations: 2 });
    finishFirst();
    expect(getWorkspaceRevision(repository)).toEqual({ revision: 3, activeMutations: 1 });
    expect(isWorkspaceRevisionCurrent(repository, 3)).toBe(false);

    finishSecond();
    expect(getWorkspaceRevision(repository)).toEqual({ revision: 4, activeMutations: 0 });
    expect(isWorkspaceRevisionCurrent(repository, 4)).toBe(true);
  });

  it("makes mutation completion idempotent", () => {
    const repository = "revision-test/idempotent";
    const finish = beginWorkspaceMutation(repository);
    finish();
    finish();

    expect(getWorkspaceRevision(repository)).toEqual({ revision: 2, activeMutations: 0 });
  });
});
