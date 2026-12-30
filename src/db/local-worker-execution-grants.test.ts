import { describe, expect, it, vi } from "vitest";
import { grantLocalWorkerTaskExecution, localWorkerExecutionTaskDigest, revokeLocalWorkerTaskExecution } from "./local-worker-execution-grants.js";
import type { DatabaseTransactionClient } from "./transaction.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const taskId = "30000000-0000-4000-8000-000000000003";
const orchestrationId = "40000000-0000-4000-8000-000000000004";
const snapshotId = "50000000-0000-4000-8000-000000000005";
const actorSubject = "owner@example.test";

function fakeClient(responses: Array<{ rows: unknown[]; rowCount: number }>) {
  const query = vi.fn(async (_sql: string, _values?: unknown[]) => {
    const next = responses.shift();
    if (!next) throw new Error("Unexpected database query");
    if (_sql.includes("INSERT INTO app.local_worker_execution_grants")) {
      return { ...next, rows: [{ grantId: String(_values?.[0]), expiresAt: 1_900_000_000_000 }] };
    }
    return next;
  });
  return { client: { query } as unknown as DatabaseTransactionClient, query };
}

function validResponses(): Array<{ rows: unknown[]; rowCount: number }> {
  return [
    { rows: [{ orchestrationId }], rowCount: 1 },
    { rows: [{ status: "running" }], rowCount: 1 },
    { rows: [{ status: "active" }], rowCount: 1 },
    { rows: [{
      taskId, orchestrationId, objective: "Run tests",
      acceptanceCriteria: ["All tests pass"], idempotencyKey: "plan:task:1",
      status: "queued", executionTarget: "local_worker",
    }], rowCount: 1 },
    { rows: [], rowCount: 0 }, // no active worker job for this task
    { rows: [{
      snapshotId, status: "committed", workspaceRevision: "12",
      snapshotSha256: "a".repeat(64), snapshotBytes: "128",
      snapshotFiles: 2, currentWorkspaceRevision: "12",
    }], rowCount: 1 },
    { rows: [{ grantId: "$generated", expiresAt: 1_900_000_000_000 }], rowCount: 1 },
    { rows: [], rowCount: 1 },
  ];
}

describe("local worker task execution grants", () => {
  const task = {
    taskId, orchestrationId, objective: "Run tests",
    acceptanceCriteria: ["All tests pass"], idempotencyKey: "plan:task:1",
    snapshotId, snapshotSha256: "a".repeat(64), workspaceRevision: 12,
  };

  it("binds the approval digest to exact task content and the immutable snapshot", () => {
    const digest = localWorkerExecutionTaskDigest(task);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(localWorkerExecutionTaskDigest({ ...task, objective: "Run arbitrary commands" })).not.toBe(digest);
    expect(localWorkerExecutionTaskDigest({ ...task, acceptanceCriteria: ["Different criteria"] })).not.toBe(digest);
    expect(localWorkerExecutionTaskDigest({ ...task, snapshotId: "70000000-0000-4000-8000-000000000007" })).not.toBe(digest);
    expect(localWorkerExecutionTaskDigest({ ...task, snapshotSha256: "b".repeat(64) })).not.toBe(digest);
    expect(localWorkerExecutionTaskDigest({ ...task, workspaceRevision: 13 })).not.toBe(digest);
  });

  it("creates a short-lived grant for the exact queued task and committed current snapshot", async () => {
    const { client, query } = fakeClient(validResponses());
    const result = await grantLocalWorkerTaskExecution(client, {
      tenantId, workspaceId, taskId, snapshotId, actorSubject,
    });
    expect(result).toMatchObject({
      grantId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      snapshotId,
      snapshotSha256: "a".repeat(64),
      workspaceRevision: 12,
    });
    expect(result.taskDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(result.expiresAt).toBeGreaterThan(Date.now());
    expect(query).toHaveBeenCalledTimes(8);
    expect(query.mock.calls[0]?.[0]).toContain("SELECT orchestration_id");
    expect(query.mock.calls[1]?.[0]).toContain("FROM app.agent_orchestrations");
    expect(query.mock.calls[1]?.[0]).toContain("FOR UPDATE");
    expect(query.mock.calls[2]?.[0]).toContain("FROM app.workspaces");
    expect(query.mock.calls[2]?.[0]).toContain("FOR UPDATE");
    expect(query.mock.calls[3]?.[0]).toContain("execution_target = 'local_worker'");
    expect(query.mock.calls[3]?.[0]).toContain("FOR UPDATE OF task");
    expect(query.mock.calls[4]?.[0]).toContain("FROM app.local_worker_jobs");
    expect(query.mock.calls[5]?.[0]).toContain("snapshot.status");
    expect(query.mock.calls[6]?.[0]).toContain("INSERT INTO app.local_worker_execution_grants");
    expect(query.mock.calls[7]?.[0]).toContain("'worker.task_execution_granted'");
  });

  it("refuses a new grant while another local worker job is active for the task", async () => {
    const responses = validResponses();
    responses[4] = { rows: [{ id: "66000000-0000-4000-8000-000000000006" }], rowCount: 1 };
    const { client, query } = fakeClient(responses);
    await expect(grantLocalWorkerTaskExecution(client, {
      tenantId, workspaceId, taskId, snapshotId, actorSubject,
    })).rejects.toThrow(/already has an active local worker job/);
    expect(query).toHaveBeenCalledTimes(5);
  });

  it("does not grant execution to a task that has already started", async () => {
    const { client, query } = fakeClient([{ rows: [], rowCount: 0 }]);
    await expect(grantLocalWorkerTaskExecution(client, {
      tenantId, workspaceId, taskId, snapshotId, actorSubject,
    })).rejects.toThrow(/unavailable for explicit local execution approval/);
    expect(query).toHaveBeenCalledTimes(1);
  });


  it("revokes an unused grant only for its approving user and writes an audit event", async () => {
    const { client, query } = fakeClient([
      { rows: [{
        taskId, orchestrationId, capability: "node_builtin_tests", taskDigest: "a".repeat(64),
      }], rowCount: 1 },
      { rows: [], rowCount: 1 },
    ]);
    await expect(revokeLocalWorkerTaskExecution(client, {
      tenantId, workspaceId, grantId: "60000000-0000-4000-8000-000000000006", actorSubject,
    })).resolves.toBe(true);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0]?.[0]).toContain("granted_by_subject = $4");
    expect(query.mock.calls[0]?.[0]).toContain("consumed_at IS NULL");
    expect(query.mock.calls[1]?.[0]).toContain("'worker.task_execution_grant_revoked'");
  });

  it("does not report revocation for consumed, expired, revoked, or differently owned grants", async () => {
    const { client, query } = fakeClient([{ rows: [], rowCount: 0 }]);
    await expect(revokeLocalWorkerTaskExecution(client, {
      tenantId, workspaceId, grantId: "60000000-0000-4000-8000-000000000006", actorSubject,
    })).resolves.toBe(false);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("rejects a stale snapshot before inserting a grant", async () => {
    const responses = validResponses();
    responses[5] = { rows: [{
      snapshotId, status: "committed", workspaceRevision: "11",
      snapshotSha256: "a".repeat(64), snapshotBytes: "128",
      snapshotFiles: 2, currentWorkspaceRevision: "12",
    }], rowCount: 1 };
    const { client, query } = fakeClient(responses);
    await expect(grantLocalWorkerTaskExecution(client, {
      tenantId, workspaceId, taskId, snapshotId, actorSubject,
    })).rejects.toThrow(/exact committed snapshot/);
    expect(query).toHaveBeenCalledTimes(6);
  });
});
