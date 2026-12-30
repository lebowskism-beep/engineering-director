import { describe, expect, it } from "vitest";
import type { DraftPullRequestResult } from "../github/github-app.js";
import { createVerifiedDraftPullRequestMemory } from "./workspace-event-memory.js";

const result: DraftPullRequestResult = {
  repository: "octo/example",
  branchName: "autodev/verified-change",
  commitSha: "b".repeat(40),
  baseBranch: "main",
  pullRequestNumber: 42,
  pullRequestUrl: "https://github.com/octo/example/pull/42",
  draft: true,
  filesPublished: 3,
  bytesPublished: 512,
};

describe("verified workspace event memory", () => {
  it("creates a deterministic execution-backed record from a verified draft PR result", () => {
    const input = {
      tenantId: "10000000-0000-4000-8000-000000000001",
      workspaceId: "20000000-0000-4000-8000-000000000002",
      repository: "octo/example",
      sourceCommitSha: "a".repeat(40),
      result,
      observedAt: "2026-12-29T12:00:00.000Z",
    };
    const first = createVerifiedDraftPullRequestMemory(input);
    const retry = createVerifiedDraftPullRequestMemory(input);
    expect(first).toEqual(retry);
    expect(first).toMatchObject({
      tenantId: input.tenantId,
      projectId: input.workspaceId,
      kind: "work_history",
      evidenceKind: "execution_backed",
      sourceRevision: result.commitSha,
      observedAt: input.observedAt,
      status: "active",
    });
    expect(first.content).toContain("pull request #42");
    expect(first.content).toContain("does not claim the pull request was merged or deployed");
  });

  it("rejects inconsistent or incomplete GitHub evidence", () => {
    expect(() => createVerifiedDraftPullRequestMemory({
      tenantId: "10000000-0000-4000-8000-000000000001",
      workspaceId: "20000000-0000-4000-8000-000000000002",
      repository: "octo/example",
      sourceCommitSha: "not-a-commit",
      result,
    })).toThrow("evidence is incomplete or inconsistent");
    expect(() => createVerifiedDraftPullRequestMemory({
      tenantId: "10000000-0000-4000-8000-000000000001",
      workspaceId: "20000000-0000-4000-8000-000000000002",
      repository: "octo/example",
      sourceCommitSha: "a".repeat(40),
      result: { ...result, repository: "octo/other" },
    })).toThrow("evidence is incomplete or inconsistent");
    expect(() => createVerifiedDraftPullRequestMemory({
      tenantId: "10000000-0000-4000-8000-000000000001",
      workspaceId: "20000000-0000-4000-8000-000000000002",
      repository: "octo/example",
      sourceCommitSha: "a".repeat(40),
      result: { ...result, draft: false } as unknown as DraftPullRequestResult,
    })).toThrow("evidence is incomplete or inconsistent");
  });
});
