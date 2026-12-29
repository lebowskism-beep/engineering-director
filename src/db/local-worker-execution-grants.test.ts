import { describe, expect, it, vi } from "vitest";
import { grantLocalWorkerTaskExecution, localWorkerExecutionTaskDigest } from "./local-worker-execution-grants.js";
import type { DatabaseTransactionClient } from "./transaction.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const taskId = "30000000-0000-4000-8000-000000000003";
const orchestrationId = "40000000-0000-4000-8000-000000000004";
const actorSubject = "owner@example.test";

function fakeClient(responses: Array<{ rows: unknown[]; rowCount: number }>) {
  const query = vi.fn(async () => {
    const next = responses.shift();
    if (!next) throw new Error("Unexpected database query");
    return next;
  });
  return { client: { query } as unknown as DatabaseTransactionClient, query };
}

describe("local worker task execution grants", () => {
  it("binds the approval digest to exact task content and the fixed capability", () => {
    const task = {
      taskId, orchestrationId, objective: "Run tests",
      acceptanceCriteria: ["All tests pass"], idempotencyKey: "plan:task:1",
    };
    const digest = localWorkerExecutionTaskDigest(task);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(localWorkerExecutionTaskDigest({ ...task, objective: "Run arbitrary commands" })).not.toBe(digest);
    expect(localWorkerExecutionTaskDigest({ ...task, acceptanceCriteria: ["Different criteria"] })).not.toBe(digest);
  });

  it("creates a short-lived grant and durable audit event for the exact queued task", async () => {
    const { client, query } = fakeClient([
      { rows: [{
        taskId, orchestrationId, objective: "Run tests",
        acceptanceCriteria: ["All tests pass"], idempotencyKey: "plan:task:1", status: "queued",
      }], rowCount: 1 },
      { rows: [{ grantId: "50000000-0000-4000-8000-000000000005" }], rowCount: 1 },
      { rows: [], rowCount: 1 },
    ]);
    const result = await grantLocalWorkerTaskExecution(client, {
      tenantId, workspaceId, taskId, actorSubject,
    });
    expect(result.grantId).toBe("50000000-0000-4000-8000-000000000005");
    expect(result.taskDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(result.expiresAt).toBeGreaterThan(Date.now());
    expect(query).toHaveBeenCalledTimes(3);
    expect(query.mock.calls[0]?.[0]).toContain("status IN ('queued', 'ready')");
    expect(query.mock.calls[1]?.[0]).toContain("INSERT INTO app.local_worker_execution_grants");
    expect(query.mock.calls[2]?.[0]).toContain("'worker.task_execution_granted'");
  });

  it("does not grant execution to a task that has already started", async () => {
    const { client, query } = fakeClient([{ rows: [], rowCount: 0 }]);
    await expect(grantLocalWorkerTaskExecution(client, {
      tenantId, workspaceId, taskId, actorSubject,
    })).rejects.toThrow(/unavailable for explicit local execution approval/);
    expect(query).toHaveBeenCalledTimes(1);
  });
});
