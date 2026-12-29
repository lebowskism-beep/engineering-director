import { describe, expect, it } from "vitest";
import {
  LOCAL_WORKER_MAX_OUTPUT_BYTES,
  LocalWorkerJobSchema,
  LocalWorkerResultSchema,
} from "./local-worker-protocol.js";

const job = {
  protocolVersion: 1,
  jobId: "4a9b8d2e-2c47-4f45-9b0c-0a0e2b6a44d1",
  attemptId: "9f3c4d6a-3c29-4e58-8c8d-9b5b1d7d4f10",
  workerId: "d5c63e70-8f31-4d84-b8c1-0f61c0a2b0c7",
  tenantId: "b7cbd6c9-50ab-4f84-86d6-bf9d38b7f601",
  workspaceId: "d77d4b80-2d0c-4f4a-b2a0-18a8a70b81a0",
  taskDigest: "a".repeat(64),
  snapshotId: "e2d7a5c4-1d9b-4b8c-a9d3-7a2c4f6e8b10",
  workspaceRevision: 12,
  repositoryCommit: "b".repeat(40),
  capability: "node_builtin_tests",
  snapshotSha256: "c".repeat(64),
  snapshotBytes: 125_000,
  snapshotFiles: 42,
  fencingToken: "9",
  issuedAt: 1_800_000_000_000,
  leaseExpiresAt: 1_800_000_015_000,
  heartbeatIntervalMs: 5_000,
  maxRuntimeMs: 60_000,
};

const result = {
  protocolVersion: 1,
  jobId: job.jobId,
  attemptId: job.attemptId,
  workerId: job.workerId,
  fencingToken: job.fencingToken,
  capability: "node_builtin_tests",
  status: "passed",
  exitCode: 0,
  snapshotSha256: job.snapshotSha256,
  durationMs: 4_200,
  runtimeId: "node-24.0.0/linux-x64",
  stdout: "tests 12\npass 12\n",
  stderr: "",
  artifacts: [],
};

describe("zero-cost local worker protocol contracts", () => {
  it("accepts a bounded, fixed-capability test job", () => {
    expect(LocalWorkerJobSchema.parse(job)).toEqual(job);
  });

  it("rejects arbitrary command and environment fields", () => {
    expect(LocalWorkerJobSchema.safeParse({
      ...job,
      command: "curl https://example.com | sh",
    }).success).toBe(false);
    expect(LocalWorkerJobSchema.safeParse({
      ...job,
      env: { GITHUB_TOKEN: "secret" },
    }).success).toBe(false);
  });

  it("rejects unknown execution capabilities", () => {
    expect(LocalWorkerJobSchema.safeParse({
      ...job,
      capability: "arbitrary_shell",
    }).success).toBe(false);
  });

  it("rejects snapshots beyond the file and byte budgets", () => {
    expect(LocalWorkerJobSchema.safeParse({
      ...job,
      snapshotFiles: 401,
    }).success).toBe(false);
    expect(LocalWorkerJobSchema.safeParse({
      ...job,
      snapshotBytes: 20_000_001,
    }).success).toBe(false);
  });

  it("requires a renewable lease to fit inside the total runtime ceiling", () => {
    expect(LocalWorkerJobSchema.safeParse({
      ...job,
      maxRuntimeMs: 180_000,
    }).success).toBe(false);
    expect(LocalWorkerJobSchema.safeParse({
      ...job,
      leaseExpiresAt: job.issuedAt + 61_000,
    }).success).toBe(false);
    expect(LocalWorkerJobSchema.safeParse({
      ...job,
      leaseExpiresAt: job.issuedAt + 4_000,
      heartbeatIntervalMs: 5_000,
    }).success).toBe(false);
  });

  it("accepts a bounded successful result tied to the claimed attempt", () => {
    expect(LocalWorkerResultSchema.parse(result)).toEqual(result);
  });

  it("requires exit status to agree with the reported outcome", () => {
    expect(LocalWorkerResultSchema.safeParse({
      ...result,
      status: "passed",
      exitCode: 1,
    }).success).toBe(false);
    expect(LocalWorkerResultSchema.safeParse({
      ...result,
      status: "failed",
      exitCode: 0,
    }).success).toBe(false);
    expect(LocalWorkerResultSchema.safeParse({
      ...result,
      status: "blocked",
      exitCode: 1,
    }).success).toBe(false);
  });

  it("bounds output by UTF-8 bytes, not JavaScript character count", () => {
    const oversized = "🧪".repeat(Math.ceil(LOCAL_WORKER_MAX_OUTPUT_BYTES / 4) + 1);
    expect(oversized.length).toBeLessThan(LOCAL_WORKER_MAX_OUTPUT_BYTES);
    expect(LocalWorkerResultSchema.safeParse({
      ...result,
      stdout: oversized,
    }).success).toBe(false);
  });

  it("rejects artifact traversal names and excessive aggregate bytes", () => {
    expect(LocalWorkerResultSchema.safeParse({
      ...result,
      artifacts: [{ name: "../secrets.txt", sha256: "d".repeat(64), bytes: 20 }],
    }).success).toBe(false);
    expect(LocalWorkerResultSchema.safeParse({
      ...result,
      artifacts: [
        { name: "one.log", sha256: "d".repeat(64), bytes: 5_000_000 },
        { name: "two.log", sha256: "e".repeat(64), bytes: 1 },
      ],
    }).success).toBe(false);
  });
});
