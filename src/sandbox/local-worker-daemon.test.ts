import { describe, expect, it, vi } from "vitest";
import { executeClaimedLocalWorkerJob, runLocalWorkerDaemon } from "./local-worker-daemon.js";
import { LocalWorkerHttpError, type LocalWorkerHttpClient } from "./local-worker-client.js";
import type { LocalWorkerJob } from "./local-worker-protocol.js";

const job: LocalWorkerJob = {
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
  snapshotBytes: 5,
  snapshotFiles: 1,
  fencingToken: "9",
  issuedAt: 1_800_000_000_000,
  leaseExpiresAt: 1_800_000_015_000,
  heartbeatIntervalMs: 5_000,
  maxRuntimeMs: 60_000,
};

function fakeClient(overrides: Record<string, unknown> = {}) {
  return {
    heartbeat: vi.fn(async () => ({ serverTime: Date.now(), recovery: { recovered: 0, requeued: 0, exhausted: 0 } })),
    claim: vi.fn(async () => job),
    renewLease: vi.fn(async () => ({ renewed: true, runtimeLimitReached: false, leaseExpiresAt: null })),
    downloadSnapshot: vi.fn(async () => ({
      archive: Buffer.from("hello"),
      manifestSha256: "d".repeat(64),
      repository: "owner/repository",
    })),
    submitResult: vi.fn(async () => "4a9b8d2e-2c47-4f45-9b0c-0a0e2b6a44d1"),
    ...overrides,
  } as unknown as LocalWorkerHttpClient & Record<string, ReturnType<typeof vi.fn>>;
}

describe("local worker daemon", () => {
  it("stops an active job when the operator aborts and never submits its result", async () => {
    const client = fakeClient();
    const operator = new AbortController();
    const outcome = await executeClaimedLocalWorkerJob(client, job, {
      signal: operator.signal,
      renewEveryMs: 60_000,
      execute: async ({ signal }) => {
        operator.abort();
        expect(signal?.aborted).toBe(true);
        return {
          status: "cancelled",
          exitCode: null,
          durationMs: 1,
          runtimeId: "test-runtime",
          stdout: "",
          stderr: "stopped",
        };
      },
    });
    expect(outcome).toEqual({ kind: "stopped" });
    expect(client.submitResult).not.toHaveBeenCalled();
  });



  it("retries a transient result acknowledgement while keeping the lease active", async () => {
    const submitResult = vi.fn()
      .mockRejectedValueOnce(new LocalWorkerHttpError(503, "acknowledgement unavailable"))
      .mockResolvedValue("88000000-0000-4000-8000-000000000008");
    const renewLease = vi.fn(async () => ({ renewed: true, runtimeLimitReached: false, leaseExpiresAt: Date.now() + 10_000 }));
    const client = fakeClient({ submitResult, renewLease });
    const outcome = await executeClaimedLocalWorkerJob(client, job, {
      renewEveryMs: 10,
      execute: async () => ({
        status: "passed",
        exitCode: 0,
        durationMs: 20,
        runtimeId: "test-runtime",
        stdout: "passed",
        stderr: "",
      }),
    });
    expect(outcome).toEqual({ kind: "accepted", resultId: "88000000-0000-4000-8000-000000000008" });
    expect(submitResult).toHaveBeenCalledTimes(2);
    expect(renewLease).toHaveBeenCalled();
  });


  it("accepts an idempotent result replay when lease renewal observes the completed job", async () => {
    const submitResult = vi.fn()
      .mockRejectedValueOnce(new LocalWorkerHttpError(503, "acknowledgement lost"))
      .mockResolvedValue("88000000-0000-4000-8000-000000000008");
    const renewLease = vi.fn(async () => ({
      renewed: false,
      runtimeLimitReached: false,
      leaseExpiresAt: null,
    }));
    const client = fakeClient({ submitResult, renewLease });
    const outcome = await executeClaimedLocalWorkerJob(client, job, {
      renewEveryMs: 10,
      execute: async () => ({
        status: "passed",
        exitCode: 0,
        durationMs: 20,
        runtimeId: "test-runtime",
        stdout: "passed",
        stderr: "",
      }),
    });
    expect(outcome).toEqual({ kind: "accepted", resultId: "88000000-0000-4000-8000-000000000008" });
    expect(submitResult).toHaveBeenCalledTimes(2);
    expect(renewLease).toHaveBeenCalled();
  });

  it("does not record a blocked result for a transient snapshot API failure", async () => {
    const client = fakeClient({
      downloadSnapshot: vi.fn(async () => { throw new LocalWorkerHttpError(503, "temporarily unavailable"); }),
    });
    await expect(executeClaimedLocalWorkerJob(client, job, { renewEveryMs: 60_000 }))
      .rejects.toMatchObject({ status: 503 });
    expect(client.submitResult).not.toHaveBeenCalled();
  });

  it("exits cleanly when stopped during an idle wait", async () => {
    const client = fakeClient({ claim: vi.fn(async () => null) });
    const operator = new AbortController();
    const events: string[] = [];
    await runLocalWorkerDaemon({
      client,
      signal: operator.signal,
      wait: async (_milliseconds, signal) => {
        operator.abort();
        expect(signal.aborted).toBe(true);
      },
      onEvent: (event) => events.push(event.type),
    });
    expect(events).toEqual(["heartbeat", "idle"]);
    expect(client.claim).toHaveBeenCalledOnce();
  });


  it("backs off and resumes after a transient network failure", async () => {
    const heartbeat = vi.fn()
      .mockRejectedValueOnce(new TypeError("network unavailable"))
      .mockResolvedValue({ serverTime: Date.now(), recovery: { recovered: 0, requeued: 0, exhausted: 0 } });
    const client = fakeClient({ heartbeat, claim: vi.fn(async () => null) });
    const operator = new AbortController();
    const events: string[] = [];
    const delays: number[] = [];
    await runLocalWorkerDaemon({
      client,
      signal: operator.signal,
      wait: async (milliseconds) => {
        delays.push(milliseconds);
        if (delays.length === 2) operator.abort();
      },
      onEvent: (event) => events.push(event.type),
    });
    expect(heartbeat).toHaveBeenCalledTimes(2);
    expect(delays).toEqual([1_000, 5_000]);
    expect(events).toEqual(["retrying", "heartbeat", "idle"]);
  });

  it("does not swallow unexpected API failures", async () => {
    const client = fakeClient({ heartbeat: vi.fn(async () => { throw new Error("offline"); }) });
    const operator = new AbortController();
    await expect(runLocalWorkerDaemon({ client, signal: operator.signal }))
      .rejects.toThrow("offline");
  });
});
