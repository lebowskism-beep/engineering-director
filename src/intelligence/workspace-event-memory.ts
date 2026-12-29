import { createHash } from "node:crypto";
import type { DraftPullRequestResult } from "../github/github-app.js";
import type { ProjectMemoryRecord } from "./project-memory.js";

function stableUuid(scope: string, sourceId: string): string {
  const bytes = createHash("sha256").update(`${scope}:${sourceId}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function createVerifiedDraftPullRequestMemory(input: {
  tenantId: string;
  workspaceId: string;
  repository: string;
  sourceCommitSha: string;
  result: DraftPullRequestResult;
  observedAt?: string;
}): ProjectMemoryRecord {
  if (
    !/^[0-9a-f]{40}$/i.test(input.sourceCommitSha) ||
    !/^[0-9a-f]{40}$/i.test(input.result.commitSha) ||
    !Number.isSafeInteger(input.result.pullRequestNumber) ||
    input.result.pullRequestNumber < 1 ||
    input.result.draft !== true ||
    input.result.repository !== input.repository ||
    !/^autodev\/[a-z0-9][a-z0-9-]{5,60}$/.test(input.result.branchName) ||
    !Number.isSafeInteger(input.result.filesPublished) ||
    input.result.filesPublished < 1 ||
    input.result.filesPublished > 400 ||
    !Number.isSafeInteger(input.result.bytesPublished) ||
    input.result.bytesPublished < 0 ||
    input.result.bytesPublished > 10_000_000 ||
    input.result.pullRequestUrl !== `https://github.com/${input.repository}/pull/${input.result.pullRequestNumber}`
  ) {
    throw new Error("Verified draft pull request evidence is incomplete or inconsistent.");
  }
  const sourceId = `github-publish:${input.repository}:${input.result.commitSha.toLowerCase()}`;
  const content = [
    `Published ${input.result.filesPublished} workspace files (${input.result.bytesPublished} bytes) to ${input.repository}.`,
    `Created commit ${input.result.commitSha.toLowerCase()} on branch ${input.result.branchName} from source ${input.sourceCommitSha.toLowerCase()}.`,
    `Opened draft pull request #${input.result.pullRequestNumber}: ${input.result.pullRequestUrl}`,
    "This records the GitHub API result; it does not claim the pull request was merged or deployed.",
  ].join(" ");
  return {
    id: stableUuid(`${input.tenantId}:${input.workspaceId}`, sourceId),
    tenantId: input.tenantId,
    projectId: input.workspaceId,
    kind: "work_history",
    content,
    evidenceKind: "execution_backed",
    sourceId,
    sourceRevision: input.result.commitSha.toLowerCase(),
    observedAt: input.observedAt ?? new Date().toISOString(),
    sensitivity: "project_confidential",
    status: "active",
    tokenEstimate: Math.ceil(content.length / 4),
  };
}
