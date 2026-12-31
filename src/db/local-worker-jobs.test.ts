import { describe, expect, it, vi } from "vitest";
import { cancelLocalWorkerJob, claimLocalWorkerJob, enqueueLocalWorkerJob, getLeasedLocalWorkerSnapshot, recoverExpiredLocalWorkerJobs, renewLocalWorkerJobLease, revokeLocalWorker, submitLocalWorkerJobResult } from "./local-worker-jobs.js";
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
    if (_sql.includes("INSERT INTO app.local_worker_jobs")) {
      return { rows: [{ jobId: String(_values?.[0]), status: "queued" }], rowCount: 1 };
    }
    return { rows: next.rows ?? [], rowCount: next.rowCount ?? 0 };
  });
  return { client: { query, release: vi.fn() } as unknown as DatabaseTransactionClient, query };
}

const orchestrationId = "44000000-0000-4000-8000-000000000004";
const taskId = "55000000-0000-4000-8000-000000000005";
const snapshotId = "aa000000-0000-4000-8000-00000000000a";
const grantId = "77000000-0000-4000-8000-000000000007";
const taskLeaseToken = "88000000-0000-4000-8000-000000000008";
const taskDigest = "a".repeat(64);
const snapshotSha256 = "c".repeat(64);
const repositoryCommit = "b".repeat(40);
const leaseExpiry = new Date("2026-12-30T22:00:15.000Z");

function parentContextRows(overrides: {
  orchestrationStatus?: string;
  workspaceStatus?: string;
  workerStatus?: string;
  task?: Record<string, unknown>;
  job?: Record<string, unknown>;
  grant?: Record<string, unknown>;
  snapshot?: Record<string, unknown>;
} = {}) {
  const task = {
    taskId, orchestrationId, status: "running", executionTarget: "local_worker",
    attemptCount: 1, maxAttempts: 3, leaseOwner: workerId, leaseToken: taskLeaseToken,
    leaseExpiresAt: leaseExpiry, taskLeaseExpired: false, dependenciesSucceeded: true,
    ...overrides.task,
  };
  const job = {
    jobId, orchestrationId, taskId, executionGrantId: grantId,
    executionGrantActorSubject: "paired-owner", snapshotId, snapshotSha256,
    workspaceRevision: 7, taskDigest, capability: "node_builtin_tests",
    status: "leased", attemptCount: 1, maxAttempts: 3, maxRuntimeMs: 60_000,
    fencingToken: "9", leaseWorkerId: workerId, leaseStartedAt: new Date("2026-12-30T22:00:00.000Z"),
    leaseExpiresAt: leaseExpiry, taskLeaseToken, taskAttemptNumber: 1,
    availableAt: new Date("2026-12-30T21:59:00.000Z"), available: true,
    leaseLive: true, taskLeaseMatches: true, repositoryCommit,
    snapshotBytes: 128, snapshotFiles: 2,
    ...overrides.job,
  };
  const grant = {
    grantId, orchestrationId, taskId, snapshotId, snapshotSha256,
    workspaceRevision: 7, capability: "node_builtin_tests", taskDigest,
    grantedBySubject: "paired-owner", consumedAt: new Date("2026-12-30T21:59:00.000Z"),
    revokedAt: null, expiresAt: new Date("2026-12-30T22:59:00.000Z"), grantUnexpired: true,
    ...overrides.grant,
  };
  return [
    { rows: [{ orchestrationId, taskId, snapshotId, executionGrantId: grantId }], rowCount: 1 },
    { rows: [{ status: overrides.orchestrationStatus ?? "running", maxConcurrency: 2 }], rowCount: 1 },
    { rows: [{ status: overrides.workspaceStatus ?? "active", revision: 7 }], rowCount: 1 },
    { rows: [task], rowCount: 1 },
    { rows: [{
      snapshotId, status: "committed", workspaceRevision: 7, repositoryCommit,
      snapshotSha256, snapshotBytes: 128, snapshotFiles: 2, currentWorkspaceRevision: 7,
      ...overrides.snapshot,
    }], rowCount: 1 },
    { rows: [grant], rowCount: 1 },
    { rows: [{
      status: overrides.workerStatus ?? "active",
      capabilities: ["node_builtin_tests"],
    }], rowCount: 1 },
    { rows: [job], rowCount: 1 },
  ];
}

function claimParentContextRows() {
  return parentContextRows({
    task: {
      status: "ready", attemptCount: 0, leaseOwner: null, leaseToken: null,
      leaseExpiresAt: null, taskLeaseExpired: null,
    },
    job: {
      status: "queued", attemptCount: 0, fencingToken: "8", leaseWorkerId: null,
      leaseStartedAt: null, leaseExpiresAt: null, taskLeaseToken: null,
      taskAttemptNumber: null, leaseLive: false, taskLeaseMatches: false,
    },
  });
}

describe("local worker job claim", () => {
  it("claims only after locking and validating the orchestration parent chain", async () => {
    const claimRows = [
      { rows: [], rowCount: 0 }, // bounded expired-job recovery
      { rows: [{ jobId }], rowCount: 1 }, // unlocked candidate discovery
      ...claimParentContextRows(),
      { rows: [{
        jobId, tenantId, workspaceId, taskDigest,
        snapshotId, workspaceRevision: 7, repositoryCommit,
        capability: "node_builtin_tests", snapshotSha256,
        snapshotBytes: 128, snapshotFiles: 2, fencingToken: "9",
        issuedAt: 1_800_000_000_000, leaseExpiresAt: 1_800_000_015_000,
        maxRuntimeMs: 60_000,
      }], rowCount: 1 },
      { rows: [{ id: taskId }], rowCount: 1 },
      { rows: [{ attemptId: "99000000-0000-4000-8000-000000000009" }], rowCount: 1 },
    ];
    const { client, query } = clientWith(claimRows);
    const result = await claimLocalWorkerJob(client, { workerId, tenantId, workspaceId });
    expect(result).toMatchObject({
      kind: "claimed",
      job: {
        protocolVersion: 1, jobId, workerId, tenantId, workspaceId,
        taskDigest, snapshotId, fencingToken: "9",
        heartbeatIntervalMs: 5_000, maxRuntimeMs: 60_000,
      },
    });
    expect(query).toHaveBeenCalledTimes(13);
    expect(query.mock.calls[2]?.[0]).toContain("SELECT orchestration_id");
    expect(query.mock.calls[3]?.[0]).toContain("FROM app.agent_orchestrations");
    expect(query.mock.calls[3]?.[0]).toContain("FOR UPDATE");
    expect(query.mock.calls[4]?.[0]).toContain("FROM app.workspaces");
    expect(query.mock.calls[4]?.[0]).toContain("FOR UPDATE");
    expect(query.mock.calls[5]?.[0]).toContain("FROM app.agent_tasks AS task");
    expect(query.mock.calls[6]?.[0]).toContain("FOR SHARE OF snapshot");
    expect(query.mock.calls[7]?.[0]).toContain("FROM app.local_worker_execution_grants");
    expect(query.mock.calls[8]?.[0]).toContain("FROM app.local_workers");
    expect(query.mock.calls[9]?.[0]).toContain("FROM app.local_worker_jobs");
    expect(query.mock.calls[10]?.[0]).toContain("task_lease_token = $6::uuid");
    expect(query.mock.calls[11]?.[0]).toContain("UPDATE app.agent_tasks");
    expect(query.mock.calls[11]?.[1]?.[6]).toBeDefined();
    expect(query.mock.calls[12]?.[0]).toContain("INSERT INTO app.local_worker_job_attempts");
  });

  it("fits the initial lease and heartbeat inside a short total-runtime ceiling", async () => {
    const { client } = clientWith([
      { rows: [], rowCount: 0 },
      { rows: [{ jobId }], rowCount: 1 },
      ...claimParentContextRows(),
      {
        rows: [{
          jobId, tenantId, workspaceId, taskDigest, snapshotId,
          workspaceRevision: 7, repositoryCommit: null, capability: "node_builtin_tests",
          snapshotSha256, snapshotBytes: 128, snapshotFiles: 2, fencingToken: "10",
          issuedAt: 1_800_000_000_000, leaseExpiresAt: 1_800_000_005_000, maxRuntimeMs: 5_000,
        }], rowCount: 1,
      },
      { rows: [{ id: taskId }], rowCount: 1 },
      { rows: [{ attemptId: "99000000-0000-4000-8000-000000000009" }], rowCount: 1 },
    ]);
    const result = await claimLocalWorkerJob(client, { workerId, tenantId, workspaceId });
    expect(result).toMatchObject({
      kind: "claimed",
      job: { heartbeatIntervalMs: 1_666, maxRuntimeMs: 5_000, leaseExpiresAt: 1_800_000_005_000 },
    });
  });

  it("does not claim work for a paused, revoked or incapable worker", async () => {
    const rows = [
      { rows: [], rowCount: 0 },
      { rows: [{ jobId }], rowCount: 1 },
      ...parentContextRows({ workerStatus: "paused" }),
    ];
    const { client } = clientWith(rows);
    await expect(claimLocalWorkerJob(client, { workerId, tenantId, workspaceId }))
      .resolves.toEqual({ kind: "worker-inactive" });
  });

  it("returns no-job after validating an idle active worker", async () => {
    const { client, query } = clientWith([
      { rows: [], rowCount: 0 },
      { rows: [], rowCount: 0 },
      { rows: [{ status: "active" }], rowCount: 1 },
      { rows: [{ status: "active", capabilities: ["node_builtin_tests"] }], rowCount: 1 },
    ]);
    await expect(claimLocalWorkerJob(client, { workerId, tenantId, workspaceId }))
      .resolves.toEqual({ kind: "no-job" });
    expect(query).toHaveBeenCalledTimes(4);
  });

  it("rejects malformed worker scope before database access", async () => {
    const { client, query } = clientWith([]);
    await expect(claimLocalWorkerJob(client, { workerId: "invalid", tenantId, workspaceId }))
      .rejects.toThrow("identity is invalid");
    expect(query).not.toHaveBeenCalled();
  });
});

describe("local worker job lease renewal", () => {
  const identity = {
    workerId, tenantId, workspaceId, jobId,
    attemptId: "99000000-0000-4000-8000-000000000009",
    fencingToken: "9",
  };

  it("renews job, task and attempt under one exact fencing tuple", async () => {
    const nextExpiry = 1_800_000_015_000;
    const { client, query } = clientWith([
      ...parentContextRows(),
      { rows: [{ attemptId: identity.attemptId }], rowCount: 1 },
      { rows: [{ currentLeaseExpiresAt: 1_800_000_010_000, nextLeaseExpiresAt: nextExpiry, maxRuntimeExpiresAt: 1_800_000_060_000 }], rowCount: 1 },
      { rows: [{ id: jobId }], rowCount: 1 },
      { rows: [{ id: taskId }], rowCount: 1 },
      { rows: [{ id: identity.attemptId }], rowCount: 1 },
    ]);
    await expect(renewLocalWorkerJobLease(client, identity)).resolves.toEqual({
      kind: "renewed", leaseExpiresAt: nextExpiry,
    });
    expect(query).toHaveBeenCalledTimes(13);
    expect(query.mock.calls[0]?.[0]).toContain("SELECT orchestration_id");
    expect(query.mock.calls[1]?.[0]).toContain("FROM app.agent_orchestrations");
    expect(query.mock.calls[2]?.[0]).toContain("FROM app.workspaces");
    expect(query.mock.calls[3]?.[0]).toContain("FROM app.agent_tasks AS task");
    expect(query.mock.calls[5]?.[0]).toContain("FROM app.local_worker_execution_grants");
    expect(query.mock.calls[6]?.[0]).toContain("FROM app.local_workers");
    expect(query.mock.calls[7]?.[0]).toContain("taskLeaseMatches");
    expect(query.mock.calls[8]?.[0]).toContain("FOR UPDATE");
    expect(query.mock.calls[9]?.[0]).toContain("lease_started_at");
    expect(query.mock.calls[10]?.[0]).toContain("UPDATE app.local_worker_jobs");
    expect(query.mock.calls[11]?.[0]).toContain("UPDATE app.agent_tasks");
    expect(query.mock.calls[12]?.[0]).toContain("UPDATE app.local_worker_job_attempts");
  });

  it("keeps the existing lease when an early heartbeat cannot extend it yet", async () => {
    const currentExpiry = 1_800_000_015_000;
    const { client, query } = clientWith([
      ...parentContextRows(),
      { rows: [{ attemptId: identity.attemptId }], rowCount: 1 },
      { rows: [{
        currentLeaseExpiresAt: currentExpiry,
        nextLeaseExpiresAt: currentExpiry,
        maxRuntimeExpiresAt: 1_800_000_060_000,
      }], rowCount: 1 },
    ]);
    await expect(renewLocalWorkerJobLease(client, identity)).resolves.toEqual({
      kind: "renewed", leaseExpiresAt: currentExpiry,
    });
    expect(query).toHaveBeenCalledTimes(10);
  });

  it("stops renewal at the immutable total-runtime ceiling", async () => {
    const { client, query } = clientWith([
      ...parentContextRows(),
      { rows: [{ attemptId: identity.attemptId }], rowCount: 1 },
      { rows: [{ currentLeaseExpiresAt: 1_800_000_060_000, nextLeaseExpiresAt: 1_800_000_060_000, maxRuntimeExpiresAt: 1_800_000_060_000 }], rowCount: 1 },
    ]);
    await expect(renewLocalWorkerJobLease(client, identity)).resolves.toEqual({
      kind: "runtime-limit", leaseExpiresAt: 1_800_000_060_000,
    });
    expect(query).toHaveBeenCalledTimes(10);
  });

  it("allows a paused worker to renew an already leased task but never claim new work", async () => {
    const nextExpiry = 1_800_000_015_000;
    const { client } = clientWith([
      ...parentContextRows({ workerStatus: "paused" }),
      { rows: [{ attemptId: identity.attemptId }], rowCount: 1 },
      { rows: [{ currentLeaseExpiresAt: 1_800_000_010_000, nextLeaseExpiresAt: nextExpiry, maxRuntimeExpiresAt: 1_800_000_060_000 }], rowCount: 1 },
      { rows: [{ id: jobId }], rowCount: 1 },
      { rows: [{ id: taskId }], rowCount: 1 },
      { rows: [{ id: identity.attemptId }], rowCount: 1 },
    ]);
    await expect(renewLocalWorkerJobLease(client, identity)).resolves.toEqual({
      kind: "renewed", leaseExpiresAt: nextExpiry,
    });
  });

  it("rejects a revoked worker and a stale parent task lease", async () => {
    const revoked = clientWith(parentContextRows({ workerStatus: "revoked" }));
    await expect(renewLocalWorkerJobLease(revoked.client, identity)).resolves.toEqual({ kind: "stale" });
    expect(revoked.query).toHaveBeenCalledTimes(8);

    const staleTask = clientWith(parentContextRows({ task: { status: "cancelled" } }));
    await expect(renewLocalWorkerJobLease(staleTask.client, identity)).resolves.toEqual({ kind: "stale" });
    expect(staleTask.query).toHaveBeenCalledTimes(8);
  });

  it("rejects malformed fencing identity before database access", async () => {
    const { client, query } = clientWith([]);
    await expect(renewLocalWorkerJobLease(client, { ...identity, fencingToken: "0" }))
      .rejects.toThrow("identity is invalid");
    expect(query).not.toHaveBeenCalled();
  });

  it("rolls back if the task or attempt cannot be renewed with the job", async () => {
    const { client } = clientWith([
      ...parentContextRows(),
      { rows: [{ attemptId: identity.attemptId }], rowCount: 1 },
      { rows: [{ currentLeaseExpiresAt: 1_800_000_010_000, nextLeaseExpiresAt: 1_800_000_015_000, maxRuntimeExpiresAt: 1_800_000_060_000 }], rowCount: 1 },
      { rows: [{ id: jobId }], rowCount: 1 },
      { rows: [], rowCount: 0 },
      { rows: [], rowCount: 0 },
    ]);
    await expect(renewLocalWorkerJobLease(client, identity))
      .rejects.toThrow("must renew together");
  });
});

describe("local worker job result submission", () => {
  const workerResult = {
    protocolVersion: 1 as const,
    jobId,
    attemptId: "99000000-0000-4000-8000-000000000009",
    workerId,
    fencingToken: "9",
    capability: "node_builtin_tests" as const,
    status: "passed" as const,
    exitCode: 0,
    snapshotSha256,
    durationMs: 1500,
    runtimeId: "oci:sha256:runtime",
    stdout: "tests passed",
    stderr: "",
    artifacts: [],
  };

  function completionResponses(jobUpdateCount = 1, taskUpdateCount = 1) {
    return [
      ...parentContextRows(),
      { rows: [], rowCount: 0 }, // no prior result
      { rows: [{ attemptId: workerResult.attemptId }], rowCount: 1 },
      { rows: [{ resultId: "88000000-0000-4000-8000-000000000008" }], rowCount: 1 },
      { rows: [{ id: workerResult.attemptId }], rowCount: 1 },
      { rows: [{ id: jobId }], rowCount: jobUpdateCount },
      { rows: [{ id: taskId }], rowCount: taskUpdateCount },
      { rows: [{ status: "running" }], rowCount: 1 },
      { rows: [{ id: orchestrationId }], rowCount: 1 },
    ];
  }

  it("records immutable evidence and leaves task acceptance to Axiom", async () => {
    const { client, query } = clientWith(completionResponses());
    await expect(submitLocalWorkerJobResult(client, {
      workerId, tenantId, workspaceId, result: workerResult,
    })).resolves.toMatchObject({ kind: "accepted" });
    expect(query).toHaveBeenCalledTimes(16);
    expect(query.mock.calls[8]?.[0]).toContain("local_worker_job_results");
    expect(query.mock.calls[8]?.[1]?.[5]).toBe("9");
    expect(query.mock.calls[9]?.[0]).toContain("FOR UPDATE");
    expect(query.mock.calls[10]?.[0]).toContain("INSERT INTO app.local_worker_job_results");
    expect(query.mock.calls[11]?.[0]).toContain("UPDATE app.local_worker_job_attempts");
    expect(query.mock.calls[12]?.[0]).toContain("UPDATE app.local_worker_jobs");
    expect(query.mock.calls[13]?.[0]).toContain("status = 'running'");
    expect(query.mock.calls[13]?.[0]).toContain("local_worker_evidence_pending_acceptance");
    expect(query.mock.calls[14]?.[0]).toContain("SELECT status FROM app.agent_tasks");
    expect(query.mock.calls[15]?.[0]).toContain("UPDATE app.agent_orchestrations");
  });

  it("allows a paused worker to finish its already leased task", async () => {
    const { client } = clientWith([
      ...parentContextRows({ workerStatus: "paused" }),
      ...completionResponses().slice(8),
    ]);
    await expect(submitLocalWorkerJobResult(client, {
      workerId, tenantId, workspaceId, result: workerResult,
    })).resolves.toMatchObject({ kind: "accepted" });
  });

  it("rejects a revoked worker or cancelled parent task", async () => {
    const revoked = clientWith(parentContextRows({ workerStatus: "revoked" }));
    await expect(submitLocalWorkerJobResult(revoked.client, {
      workerId, tenantId, workspaceId, result: workerResult,
    })).resolves.toEqual({ kind: "stale" });
    expect(revoked.query).toHaveBeenCalledTimes(8);

    const cancelled = clientWith([
      ...parentContextRows({ task: { status: "cancelled" } }),
      { rows: [], rowCount: 0 },
    ]);
    await expect(submitLocalWorkerJobResult(cancelled.client, {
      workerId, tenantId, workspaceId, result: workerResult,
    })).resolves.toEqual({ kind: "stale" });
    expect(cancelled.query).toHaveBeenCalledTimes(9);
  });

  it("rejects a stale fencing token or mismatched snapshot", async () => {
    const staleFence = clientWith([
      ...parentContextRows({ job: { fencingToken: "8" } }),
      { rows: [], rowCount: 0 },
    ]);
    await expect(submitLocalWorkerJobResult(staleFence.client, {
      workerId, tenantId, workspaceId, result: workerResult,
    })).resolves.toEqual({ kind: "stale" });

    const staleSnapshot = clientWith([
      ...parentContextRows({ job: { snapshotSha256: "d".repeat(64) } }),
      { rows: [], rowCount: 0 },
    ]);
    await expect(submitLocalWorkerJobResult(staleSnapshot.client, {
      workerId, tenantId, workspaceId, result: workerResult,
    })).resolves.toEqual({ kind: "stale" });
  });

  it("returns the original acknowledgement for an exact replay after a lost response", async () => {
    const { createHash } = await import("node:crypto");
    const resultSha256 = createHash("sha256").update(JSON.stringify(workerResult), "utf8").digest("hex");
    const { client, query } = clientWith([
      ...parentContextRows({
        orchestrationStatus: "succeeded",
        task: { status: "succeeded", leaseOwner: null, leaseToken: null, leaseExpiresAt: null },
        job: { status: "passed", leaseWorkerId: null, leaseLive: false, taskLeaseMatches: false },
      }),
      { rows: [{ resultId: "88000000-0000-4000-8000-000000000008", resultSha256 }], rowCount: 1 },
    ]);
    await expect(submitLocalWorkerJobResult(client, {
      workerId, tenantId, workspaceId, result: workerResult,
    })).resolves.toEqual({ kind: "accepted", resultId: "88000000-0000-4000-8000-000000000008" });
    expect(query).toHaveBeenCalledTimes(9);
  });

  it("rolls back if the task cannot be completed after the job evidence is recorded", async () => {
    const { client } = clientWith(completionResponses(1, 0));
    await expect(submitLocalWorkerJobResult(client, {
      workerId, tenantId, workspaceId, result: workerResult,
    })).rejects.toThrow("orchestration task could not be released for acceptance review");
  });
});

describe("leased worker snapshot access", () => {
  const identity = {
    workerId, tenantId, workspaceId, jobId,
    attemptId: "99000000-0000-4000-8000-000000000009",
    fencingToken: "9",
  };

  it("returns only the exact committed snapshot bound to the live task and worker lease", async () => {
    const { client, query } = clientWith([
      ...parentContextRows(),
      { rows: [{ id: identity.attemptId }], rowCount: 1 },
    ]);
    await expect(getLeasedLocalWorkerSnapshot(client, identity)).resolves.toEqual({
      snapshotId, snapshotSha256, snapshotBytes: 128, snapshotFiles: 2,
    });
    expect(query).toHaveBeenCalledTimes(9);
    expect(query.mock.calls[0]?.[0]).toContain("SELECT orchestration_id");
    expect(query.mock.calls[8]?.[0]).toContain("FROM app.local_worker_job_attempts");
    expect(query.mock.calls[8]?.[0]).toContain("FOR UPDATE");
  });

  it("rejects paused/revoked workers, expired leases and cancelled parent tasks", async () => {
    const paused = clientWith(parentContextRows({ workerStatus: "paused" }));
    await expect(getLeasedLocalWorkerSnapshot(paused.client, identity)).resolves.toBeNull();
    expect(paused.query).toHaveBeenCalledTimes(8);

    const expired = clientWith(parentContextRows({ job: { leaseLive: false } }));
    await expect(getLeasedLocalWorkerSnapshot(expired.client, identity)).resolves.toBeNull();

    const cancelled = clientWith(parentContextRows({ task: { status: "cancelled" } }));
    await expect(getLeasedLocalWorkerSnapshot(cancelled.client, identity)).resolves.toBeNull();
  });

  it("rejects malformed transfer identity before database access", async () => {
    const { client, query } = clientWith([]);
    await expect(getLeasedLocalWorkerSnapshot(client, { ...identity, fencingToken: "0" }))
      .rejects.toThrow("identity is invalid");
    expect(query).not.toHaveBeenCalled();
  });
});

describe("local worker job cancellation", () => {
  const cancellation = { tenantId, workspaceId, jobId, actorSubject: "verified-owner" };

  it("cancels a queued job and releases its ready task back to queued", async () => {
    const queuedParentRows = parentContextRows({
      task: { status: "ready", leaseOwner: null, leaseToken: null, leaseExpiresAt: null },
      job: {
        status: "queued", leaseWorkerId: null, leaseStartedAt: null,
        leaseExpiresAt: null, taskLeaseToken: null, taskAttemptNumber: null,
        leaseLive: false, taskLeaseMatches: false,
      },
    });
    queuedParentRows.splice(6, 1); // no worker row exists on an unclaimed job
    const { client, query } = clientWith([
      { rows: [{ workerId: null }], rowCount: 1 },
      ...queuedParentRows,
      { rows: [{ id: jobId }], rowCount: 1 },
      { rows: [], rowCount: 0 }, // actor-kind transaction setting
      { rows: [{ id: taskId }], rowCount: 1 },
      { rows: [{ status: "queued" }], rowCount: 1 }, // orchestration aggregate read
      { rows: [], rowCount: 1 }, // orchestration aggregate update
      { rows: [{ id: "audit-event" }], rowCount: 1 },
    ]);
    await expect(cancelLocalWorkerJob(client, cancellation)).resolves.toEqual({ kind: "cancelled" });
    expect(query).toHaveBeenCalledTimes(14);
    expect(query.mock.calls[1]?.[0]).toContain("SELECT orchestration_id");
    expect(query.mock.calls[8]?.[0]).toContain("SET status = 'cancelled'");
    expect(query.mock.calls[9]?.[0]).toContain("set_config('app.orchestration_actor_kind', 'user', true)");
    expect(query.mock.calls[10]?.[0]).toContain("SET status = 'queued'");
    expect(query.mock.calls[13]?.[0]).toContain("worker.job_cancelled");
  });

  it("fences the matching running task and attempt when cancelling a leased job", async () => {
    const { client, query } = clientWith([
      { rows: [{ workerId }], rowCount: 1 },
      ...parentContextRows(),
      { rows: [{ attemptId: "99000000-0000-4000-8000-000000000009" }], rowCount: 1 },
      { rows: [{ id: "99000000-0000-4000-8000-000000000009" }], rowCount: 1 },
      { rows: [{ id: jobId }], rowCount: 1 },
      { rows: [], rowCount: 0 }, // actor-kind transaction setting
      { rows: [{ id: taskId }], rowCount: 1 },
      { rows: [{ status: "running" }], rowCount: 1 }, // orchestration aggregate read
      { rows: [], rowCount: 1 }, // orchestration aggregate update
      { rows: [{ id: "audit-event" }], rowCount: 1 },
    ]);
    await expect(cancelLocalWorkerJob(client, cancellation)).resolves.toEqual({ kind: "cancelled" });
    expect(query).toHaveBeenCalledTimes(17);
    expect(query.mock.calls[9]?.[0]).toContain("FOR UPDATE");
    expect(query.mock.calls[10]?.[0]).toContain("SET status = 'cancelled'");
    expect(query.mock.calls[11]?.[0]).toContain("SET status = 'cancelled'");
    expect(query.mock.calls[12]?.[0]).toContain("set_config('app.orchestration_actor_kind', 'user', true)");
    expect(query.mock.calls[13]?.[0]).toContain("SET status = 'timed-out'");
    expect(query.mock.calls[14]?.[0]).toContain("SELECT status FROM app.agent_tasks");
    expect(query.mock.calls[15]?.[0]).toContain("UPDATE app.agent_orchestrations");
  });

  it("does not time out a running task when its lease no longer matches the leased job", async () => {
    const { client, query } = clientWith([
      { rows: [{ workerId }], rowCount: 1 },
      ...parentContextRows({ job: { taskLeaseMatches: false } }),
      { rows: [{ attemptId: "99000000-0000-4000-8000-000000000009" }], rowCount: 1 },
      { rows: [{ id: "99000000-0000-4000-8000-000000000009" }], rowCount: 1 },
      { rows: [{ id: jobId }], rowCount: 1 },
      { rows: [], rowCount: 0 }, // actor-kind transaction setting
      { rows: [{ id: "audit-event" }], rowCount: 1 },
    ]);
    await expect(cancelLocalWorkerJob(client, cancellation)).resolves.toEqual({ kind: "cancelled" });
    expect(query.mock.calls.some(([sql]) => String(sql).includes("SET status = 'timed-out'"))).toBe(false);
    expect(query.mock.calls.some(([sql]) => String(sql).includes("lease_owner = $7::uuid"))).toBe(false);
  });

  it("returns not found or already-terminal without mutating unrelated state", async () => {
    const missing = clientWith([{ rows: [], rowCount: 0 }]);
    await expect(cancelLocalWorkerJob(missing.client, cancellation)).resolves.toEqual({ kind: "not-found" });

    const terminalParentRows = parentContextRows({ job: { status: "passed" } });
    terminalParentRows.splice(6, 1);
    const terminal = clientWith([
      { rows: [{ workerId: null }], rowCount: 1 },
      ...terminalParentRows,
    ]);
    await expect(cancelLocalWorkerJob(terminal.client, cancellation)).resolves.toEqual({ kind: "already-terminal" });
    expect(terminal.query).toHaveBeenCalledTimes(8);
  });
});

describe("expired local worker lease recovery", () => {
  const candidate = {
    jobId,
    workerId,
    fencingToken: "9",
    attemptId: "77000000-0000-4000-8000-000000000007",
    actorSubject: "paired-owner",
  };

  it("expires the old attempt before requeueing and audits the recovery", async () => {
    const { client, query } = clientWith([
      { rows: [{ ...candidate, attemptCount: 1, maxAttempts: 3 }], rowCount: 1 },
      { rows: [{ id: candidate.attemptId }], rowCount: 1 },
      { rows: [{ id: jobId }], rowCount: 1 },
      { rows: [], rowCount: 1 },
    ]);
    const { recoverExpiredLocalWorkerJobs } = await import("./local-worker-jobs.js");
    await expect(recoverExpiredLocalWorkerJobs(client, { tenantId, workspaceId }))
      .resolves.toEqual({ recovered: 1, requeued: 1, exhausted: 0 });
    expect(query).toHaveBeenCalledTimes(4);
    expect(query.mock.calls[0]?.[0]).toContain("FOR UPDATE OF job, attempt SKIP LOCKED");
    expect(query.mock.calls[1]?.[1]?.[6]).toBe("expired");
    expect(query.mock.calls[2]?.[1]?.[6]).toBe("queued");
    expect(query.mock.calls[3]?.[0]).toContain("worker.job_lease_expired");
  });

  it("terminates jobs at their retry ceiling instead of leaving unclaimable queue entries", async () => {
    const { client, query } = clientWith([
      { rows: [{ ...candidate, attemptCount: 3, maxAttempts: 3 }], rowCount: 1 },
      { rows: [{ id: candidate.attemptId }], rowCount: 1 },
      { rows: [{ id: jobId }], rowCount: 1 },
      { rows: [], rowCount: 1 },
    ]);
    const { recoverExpiredLocalWorkerJobs } = await import("./local-worker-jobs.js");
    await expect(recoverExpiredLocalWorkerJobs(client, { tenantId, workspaceId }))
      .resolves.toEqual({ recovered: 1, requeued: 0, exhausted: 1 });
    expect(query.mock.calls[1]?.[1]?.[6]).toBe("cancelled");
    expect(query.mock.calls[2]?.[1]?.[6]).toBe("cancelled");
    expect(query.mock.calls[2]?.[1]?.[7]).toBe("worker_attempts_exhausted");
  });

  it("rejects an invalid batch limit before database access", async () => {
    const { client, query } = clientWith([]);
    const { recoverExpiredLocalWorkerJobs } = await import("./local-worker-jobs.js");
    await expect(recoverExpiredLocalWorkerJobs(client, { tenantId, workspaceId, limit: 101 }))
      .rejects.toThrow("scope or batch limit is invalid");
    expect(query).not.toHaveBeenCalled();
  });
});


describe("expired worker lease recovery", () => {
  const expired = {
    jobId,
    workerId,
    attemptId: "77000000-0000-4000-8000-000000000007",
    fencingToken: "9",
    attemptCount: 1,
    maxAttempts: 2,
    actorSubject: "paired-owner",
  };

  it("expires the old attempt, clears lease start, and requeues within the retry budget", async () => {
    const { client, query } = clientWith([
      { rows: [expired], rowCount: 1 },
      { rows: [{ id: expired.attemptId }], rowCount: 1 },
      { rows: [{ id: jobId }], rowCount: 1 },
      { rows: [], rowCount: 0 },
    ]);
    await expect(recoverExpiredLocalWorkerJobs(client, { tenantId, workspaceId }))
      .resolves.toEqual({ recovered: 1, requeued: 1, exhausted: 0 });
    expect(query).toHaveBeenCalledTimes(4);
    expect(query.mock.calls[1]?.[0]).toContain("status = $7, completed_at = now()");
    expect(query.mock.calls[2]?.[0]).toContain("lease_started_at = NULL");
    expect(query.mock.calls[2]?.[0]).toContain("completed_at = CASE WHEN $7 = 'cancelled' THEN now() ELSE NULL END");
    expect(query.mock.calls[3]?.[0]).toContain("worker.job_lease_expired");
  });

  it("cancels a job after its final permitted attempt", async () => {
    const exhaustedJob = { ...expired, attemptCount: 2, maxAttempts: 2 };
    const { client, query } = clientWith([
      { rows: [exhaustedJob], rowCount: 1 },
      { rows: [{ id: exhaustedJob.attemptId }], rowCount: 1 },
      { rows: [{ id: jobId }], rowCount: 1 },
      { rows: [], rowCount: 0 },
    ]);
    await expect(recoverExpiredLocalWorkerJobs(client, { tenantId, workspaceId, limit: 1 }))
      .resolves.toEqual({ recovered: 1, requeued: 0, exhausted: 1 });
    expect(query.mock.calls[2]?.[1]?.[6]).toBe("cancelled");
    expect(query.mock.calls[2]?.[0]).toContain("lease_started_at = NULL");
  });

  it("rejects invalid recovery batch limits before database access", async () => {
    const { client, query } = clientWith([]);
    await expect(recoverExpiredLocalWorkerJobs(client, { tenantId, workspaceId, limit: 101 }))
      .rejects.toThrow("scope or batch limit is invalid");
    expect(query).not.toHaveBeenCalled();
  });
});


describe("local worker job enqueue", () => {
  const taskId = "55000000-0000-4000-8000-000000000005";
  const snapshotId = "aa000000-0000-4000-8000-00000000000a";
  const actorSubject = "owner@example.test";
  const executionGrantId = "77000000-0000-4000-8000-000000000007";
  const input = { tenantId, workspaceId, taskId, snapshotId, executionGrantId, actorSubject };

  function enqueueResponses(existingRows: unknown[] = []) {
    return [
      { rows: [{ status: "active" }], rowCount: 1 },
      { rows: [{
        taskId,
        orchestrationId: "44000000-0000-4000-8000-000000000004",
        status: "ready",
        executionTarget: "local_worker",
        objective: "Run the bounded Node.js test suite.",
        acceptanceCriteria: ["All tests pass."],
        idempotencyKey: "task-test-run-1",
      }], rowCount: 1 },
      { rows: [{
        snapshotId,
        status: "committed",
        workspaceRevision: "12",
        repositoryCommit: "b".repeat(40),
        snapshotSha256: "c".repeat(64),
        snapshotBytes: "128",
        snapshotFiles: 2,
        currentWorkspaceRevision: "12",
      }], rowCount: 1 },
      { rows: existingRows, rowCount: existingRows.length },
      { rows: [{ grantId: executionGrantId }], rowCount: 1 },
      { rows: [{ id: executionGrantId }], rowCount: 1 },
    ];
  }

  it("queues only a local-worker task against the exact committed current snapshot", async () => {
    const { client, query } = clientWith([
      ...enqueueResponses(),
      { rows: [{ jobId: "66000000-0000-4000-8000-000000000006", status: "queued" }], rowCount: 1 },
      { rows: [], rowCount: 1 },
    ]);
    const queued = await enqueueLocalWorkerJob(client, input);
    expect(queued).toMatchObject({ kind: "queued", status: "queued" });
    expect(queued.jobId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(query).toHaveBeenCalledTimes(8);
    expect(query.mock.calls[0]?.[0]).toContain("FROM app.workspaces");
    expect(query.mock.calls[0]?.[0]).toContain("FOR UPDATE");
    expect(query.mock.calls[1]?.[0]).toContain("FROM app.agent_tasks AS task");
    expect(query.mock.calls[1]?.[0]).toContain("execution_target");
    expect(query.mock.calls[1]?.[0]).toContain("FOR UPDATE OF task");
    expect(query.mock.calls[2]?.[0]).toContain("FOR SHARE OF snapshot, workspace");
    expect(query.mock.calls[3]?.[0]).not.toContain("FOR UPDATE");
    expect(query.mock.calls[4]?.[0]).toContain("granted_by_subject = $10");
    expect(query.mock.calls[4]?.[1]?.[9]).toBe(actorSubject);
    expect(query.mock.calls[5]?.[0]).toContain("SET consumed_at = now()");
    expect(query.mock.calls[6]?.[0]).toContain("INSERT INTO app.local_worker_jobs");
    expect(query.mock.calls[6]?.[1]?.[7]).toBe(actorSubject);
    expect(query.mock.calls[7]?.[0]).toContain("'worker.job_queued'");
    expect(query.mock.calls[7]?.[1]?.[3]).toContain(executionGrantId);
  });

  it("returns an existing task/snapshot job without consuming the grant again", async () => {
    const existingJobId = "66000000-0000-4000-8000-000000000006";
    const { client, query } = clientWith(enqueueResponses([{ jobId: existingJobId, status: "leased", grantId: executionGrantId, snapshotId, capability: "node_builtin_tests" }]));
    await expect(enqueueLocalWorkerJob(client, input)).resolves.toEqual({
      kind: "existing",
      jobId: existingJobId,
      status: "leased",
    });
    expect(query).toHaveBeenCalledTimes(4);
  });

  it("refuses a second active job even when a different grant and snapshot are supplied", async () => {
    const responses = enqueueResponses([{
      jobId: "66000000-0000-4000-8000-000000000006",
      status: "leased",
      grantId: "88000000-0000-4000-8000-000000000008",
      snapshotId: "bb000000-0000-4000-8000-00000000000b",
    }]);
    const { client, query } = clientWith(responses);
    await expect(enqueueLocalWorkerJob(client, input))
      .rejects.toThrow(/different active worker job/);
    expect(query).toHaveBeenCalledTimes(4);
  });

  it("allows a new grant to create a new job only after the task was explicitly retried", async () => {
    const responses = enqueueResponses([{
      jobId: "66000000-0000-4000-8000-000000000006",
      status: "failed",
      grantId: "88000000-0000-4000-8000-000000000008",
    }]);
    responses[1] = {
      rows: [{
        taskId,
        orchestrationId: "44000000-0000-4000-8000-000000000004",
        status: "queued",
        executionTarget: "local_worker",
        objective: "Run the bounded Node.js test suite.",
        acceptanceCriteria: ["All tests pass."],
        idempotencyKey: "task-test-run-1",
      }],
      rowCount: 1,
    };
    const { client, query } = clientWith([
      ...responses,
      { rows: [{ grantId: executionGrantId }], rowCount: 1 },
      { rows: [{ id: executionGrantId }], rowCount: 1 },
      { rows: [{ jobId: "99000000-0000-4000-8000-000000000009", status: "queued" }], rowCount: 1 },
      { rows: [], rowCount: 1 },
    ]);
    await expect(enqueueLocalWorkerJob(client, input)).resolves.toMatchObject({
      kind: "queued", status: "queued",
    });
    expect(query).toHaveBeenCalledTimes(8);
  });

  it("rejects provider-lane tasks before reading snapshots or grants", async () => {
    const responses = enqueueResponses();
    responses[1] = { rows: [{
      taskId, orchestrationId: "44000000-0000-4000-8000-000000000004",
      status: "ready", executionTarget: "provider", objective: "No",
      acceptanceCriteria: [], idempotencyKey: "provider-task",
    }], rowCount: 1 };
    const { client, query } = clientWith(responses);
    await expect(enqueueLocalWorkerJob(client, input)).rejects.toThrow(/task provenance is invalid/);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("rejects a stale snapshot before attempting to queue work", async () => {
    const responses = enqueueResponses();
    responses[2] = { rows: [{
      snapshotId,
      status: "committed",
      workspaceRevision: "11",
      repositoryCommit: "b".repeat(40),
      snapshotSha256: "c".repeat(64),
      snapshotBytes: "128",
      snapshotFiles: 2,
      currentWorkspaceRevision: "12",
    }], rowCount: 1 };
    const { client, query } = clientWith(responses);
    await expect(enqueueLocalWorkerJob(client, input)).rejects.toThrow(/exact committed snapshot/);
    expect(query).toHaveBeenCalledTimes(3);
  });

  it("rejects malformed task identity before database access", async () => {
    const { client, query } = clientWith([]);
    await expect(enqueueLocalWorkerJob(client, { ...input, taskId: "invalid" }))
      .rejects.toThrow(/enqueue identity/);
    expect(query).not.toHaveBeenCalled();
  });
});


describe("local worker revocation", () => {
  const secondJobId = "66000000-0000-4000-8000-000000000016";
  const secondTaskId = "55000000-0000-4000-8000-000000000015";
  const secondSnapshotId = "aa000000-0000-4000-8000-00000000001a";
  const secondGrantId = "77000000-0000-4000-8000-000000000017";
  const secondTaskLeaseToken = "88000000-0000-4000-8000-000000000018";
  const attemptId = "99000000-0000-4000-8000-000000000019";
  const secondAttemptId = "99000000-0000-4000-8000-000000000029";

  function revocationClient(options: { changedLeaseSet?: boolean } = {}) {
    const firstDiscovery = [{
      jobId, orchestrationId, taskId, snapshotId, executionGrantId: grantId,
    }, {
      jobId: secondJobId, orchestrationId, taskId: secondTaskId,
      snapshotId: secondSnapshotId, executionGrantId: secondGrantId,
    }];
    const jobs = [{
      jobId, orchestrationId, taskId, leaseWorkerId: workerId, fencingToken: "9", leaseExpiresAt: leaseExpiry,
      taskLeaseToken, taskAttemptNumber: 1, status: "leased",
    }, {
      jobId: secondJobId, orchestrationId, taskId: secondTaskId,
      leaseWorkerId: workerId, fencingToken: "10", leaseExpiresAt: leaseExpiry,
      taskLeaseToken: secondTaskLeaseToken, taskAttemptNumber: 2, status: "leased",
    }];
    const attempts = [{
      attemptId, jobId, workerId, fencingToken: "9",
    }, {
      attemptId: secondAttemptId, jobId: secondJobId, workerId, fencingToken: "10",
    }];
    let discoveryCount = 0;
    const calls: string[] = [];
    const query = vi.fn(async (sql: string, values?: unknown[]) => {
      calls.push(sql);
      if (sql.includes("FROM app.local_worker_jobs") && sql.includes("lease_worker_id = $3")) {
        discoveryCount += 1;
        return {
          rows: options.changedLeaseSet && discoveryCount === 2 ? firstDiscovery.slice(0, 1) : firstDiscovery,
          rowCount: options.changedLeaseSet && discoveryCount === 2 ? 1 : 2,
        };
      }
      if (sql.includes("FROM app.agent_orchestrations") && sql.includes("FOR UPDATE")) {
        return { rows: [{ id: orchestrationId }], rowCount: 1 };
      }
      if (sql.includes("FROM app.workspaces") && sql.includes("FOR UPDATE")) {
        return { rows: [{ id: workspaceId }], rowCount: 1 };
      }
      if (sql.includes("FROM app.agent_tasks") && sql.includes("FOR UPDATE")) {
        return { rows: [{ id: taskId }, { id: secondTaskId }], rowCount: 2 };
      }
      if (sql.includes("FROM app.workspace_snapshots") && sql.includes("FOR SHARE")) {
        return { rows: [{ id: snapshotId }, { id: secondSnapshotId }], rowCount: 2 };
      }
      if (sql.includes("FROM app.local_worker_execution_grants") && sql.includes("FOR UPDATE")) {
        return { rows: [{ id: grantId }, { id: secondGrantId }], rowCount: 2 };
      }
      if (sql.includes("SELECT status FROM app.local_workers")) {
        return { rows: [{ status: "active" }], rowCount: 1 };
      }
      if (sql.includes("FROM app.local_worker_jobs") && sql.includes("ANY($3::uuid[])") && sql.includes("FOR UPDATE")) {
        return { rows: jobs, rowCount: 2 };
      }
      if (sql.includes("FROM app.local_worker_job_attempts") && sql.includes("ANY($3::uuid[])")) {
        return { rows: attempts, rowCount: 2 };
      }
      if (sql.includes("UPDATE app.local_worker_job_attempts")) {
        return { rows: [{ id: values?.[2] }], rowCount: 1 };
      }
      if (sql.includes("UPDATE app.local_worker_jobs")) {
        return { rows: [{ id: values?.[2] }], rowCount: 1 };
      }
      if (sql.includes("UPDATE app.agent_tasks")) {
        return { rows: [{ id: values?.[3] }], rowCount: 1 };
      }
      if (sql.includes("SELECT status FROM app.agent_tasks")) {
        return { rows: [{ status: "timed-out" }, { status: "timed-out" }], rowCount: 2 };
      }
      if (sql.includes("UPDATE app.agent_orchestrations")) {
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("UPDATE app.local_workers")) {
        return { rows: [{ id: workerId }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO app.audit_events")) {
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("set_config")) return { rows: [], rowCount: 1 };
      throw new Error("Unexpected revocation query: " + sql);
    });
    return { client: { query, release: vi.fn() } as unknown as DatabaseTransactionClient, query, calls };
  }

  it("atomically cancels every exact active job and attempt before fencing its task lease", async () => {
    const { client, calls } = revocationClient();
    const result = await revokeLocalWorker(client, {
      tenantId, workspaceId, workerId, actorSubject: "workspace-owner",
    });
    expect(result).toEqual({ kind: "revoked", cancelledJobs: 2, timedOutTasks: 2 });
    const attemptUpdates = calls.filter((sql) => sql.includes("UPDATE app.local_worker_job_attempts"));
    const jobUpdates = calls.filter((sql) => sql.includes("UPDATE app.local_worker_jobs"));
    const taskUpdates = calls.filter((sql) => sql.includes("UPDATE app.agent_tasks"));
    expect(attemptUpdates).toHaveLength(2);
    expect(jobUpdates).toHaveLength(2);
    expect(taskUpdates).toHaveLength(2);
    expect(calls.findIndex((sql) => sql.includes("UPDATE app.local_worker_job_attempts")))
      .toBeLessThan(calls.findIndex((sql) => sql.includes("UPDATE app.local_worker_jobs")));
    expect(calls.findIndex((sql) => sql.includes("UPDATE app.local_worker_jobs")))
      .toBeLessThan(calls.findIndex((sql) => sql.includes("UPDATE app.agent_tasks")));
  });

  it("returns a retryable conflict without mutating state if a claim changes the active lease set", async () => {
    const { client, calls } = revocationClient({ changedLeaseSet: true });
    const result = await revokeLocalWorker(client, {
      tenantId, workspaceId, workerId, actorSubject: "workspace-owner",
    });
    expect(result).toEqual({ kind: "retryable-conflict" });
    expect(calls.some((sql) => sql.startsWith("UPDATE "))).toBe(false);
  });
});
