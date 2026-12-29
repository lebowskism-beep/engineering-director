import { describe, expect, it, vi } from "vitest";
import { claimLocalWorkerJob } from "./local-worker-jobs.js";
import type { DatabaseTransactionClient } from "./transaction.js";

const workerId = "33000000-0000-4000-8000-000000000003";
const tenantId = "11000000-0000-4000-8000-000000000001";
const workspaceId = "22000000-0000-4000-8000-000000000002";
const jobId = "66000000-0000-4000-8000-000000000006";

function clientWith(responses: Array<{ rows?: unknown[]; rowCount?: number | null }>) {
  const queue = [...responses];
  const query = vi.fn(async (_sql: string, _values?: unknown[]) => {
    const next = queue.shift();
    if (!next) throw new Error("Unexpected query.");
    return { rows: next.rows ?? [], rowCount: next.rowCount ?? 0 };
  });
  return { client: { query, release: vi.fn() } as unknown as DatabaseTransactionClient, query };
}

describe("local worker job claim", () => {
  it("locks the active worker, claims one queued job with SKIP LOCKED and records a fenced attempt", async () => {
    const { client, query } = clientWith([
      { rows: [{ status: "active", workspaceStatus: "active", capabilities: ["node_builtin_tests"] }], rowCount: 1 },
      { rows: [{ jobId }], rowCount: 1 },
      {
        rows: [{
          jobId, tenantId, workspaceId,
          taskDigest: "a".repeat(64),
          snapshotId: "aa000000-0000-4000-8000-00000000000a",
          workspaceRevision: 7,
          repositoryCommit: "b".repeat(40),
          capability: "node_builtin_tests",
          snapshotSha256: "c".repeat(64),
          snapshotBytes: 128,
          snapshotFiles: 2,
          fencingToken: 9,
          issuedAt: 1_800_000_000_000,
          leaseExpiresAt: 1_800_000_015_000,
          maxRuntimeMs: 60_000,
        }],
        rowCount: 1,
      },
      { rows: [{ attemptId: "77000000-0000-4000-8000-000000000007" }], rowCount: 1 },
    ]);

    const result = await claimLocalWorkerJob(client, { workerId, tenantId, workspaceId });
    expect(result).toMatchObject({
      kind: "claimed",
      job: {
        jobId, workerId, tenantId, workspaceId,
        taskDigest: "a".repeat(64),
        snapshotId: "aa000000-0000-4000-8000-00000000000a",
        fencingToken: 9,
        heartbeatIntervalMs: 5_000,
        maxRuntimeMs: 60_000,
      },
    });
    expect(query).toHaveBeenCalledTimes(4);
    expect(query.mock.calls[0]?.[0]).toContain("FOR UPDATE");
    expect(query.mock.calls[1]?.[0]).toContain("FOR UPDATE SKIP LOCKED");
    expect(query.mock.calls[2]?.[0]).toContain("fencing_token = fencing_token + 1");
    expect(query.mock.calls[2]?.[0]).toContain("lease_expires_at = now()");
    expect(query.mock.calls[3]?.[0]).toContain("INSERT INTO app.local_worker_job_attempts");
  });

  it("does not claim work for a paused, revoked or incapable worker", async () => {
    const { client, query } = clientWith([{
      rows: [{ status: "paused", capabilities: ["node_builtin_tests"] }],
      rowCount: 1,
    }]);
    await expect(claimLocalWorkerJob(client, { workerId, tenantId, workspaceId }))
      .resolves.toEqual({ kind: "worker-inactive" });
    expect(query).toHaveBeenCalledOnce();
  });

  it("returns no-job without touching queue state when no job is available", async () => {
    const { client, query } = clientWith([
      { rows: [{ status: "active", workspaceStatus: "active", capabilities: ["node_builtin_tests"] }], rowCount: 1 },
      { rows: [], rowCount: 0 },
    ]);
    await expect(claimLocalWorkerJob(client, { workerId, tenantId, workspaceId }))
      .resolves.toEqual({ kind: "no-job" });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("rejects malformed worker scope before database access", async () => {
    const { client, query } = clientWith([]);
    await expect(claimLocalWorkerJob(client, { workerId: "invalid", tenantId, workspaceId }))
      .rejects.toThrow("identity is invalid");
    expect(query).not.toHaveBeenCalled();
  });
});
