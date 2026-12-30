import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockEnqueue } = vi.hoisted(() => ({ mockEnqueue: vi.fn() }));
vi.mock("../db/local-worker-jobs.js", () => ({ enqueueLocalWorkerJob: mockEnqueue }));

import { dispatchLocalWorkerOrchestrationTask } from "./local-worker-coordinator.js";
import type { DatabaseTransactionClient } from "../db/transaction.js";

const tenantId = "10000000-0000-4000-8000-000000000001";
const workspaceId = "20000000-0000-4000-8000-000000000002";
const orchestrationId = "30000000-0000-4000-8000-000000000003";
const taskId = "40000000-0000-4000-8000-000000000004";
const snapshotId = "50000000-0000-4000-8000-000000000005";
const grantId = "60000000-0000-4000-8000-000000000006";
const actorSubject = "verified-owner";

function input() {
  return { tenantId, workspaceId, taskId, snapshotId, executionGrantId: grantId, actorSubject };
}

function clientWith(rows: unknown[][], rowCounts: number[] = []): DatabaseTransactionClient {
  const query = vi.fn(async () => {
    const index = query.mock.calls.length - 1;
    return { rows: rows[index] ?? [], rowCount: rowCounts[index] ?? (rows[index]?.length ?? 0) };
  });
  return { query } as unknown as DatabaseTransactionClient;
}

function prefix(task: Record<string, unknown> = {
  taskId, status: "queued", executionTarget: "local_worker",
  attemptCount: 0, maxAttempts: 2, dependenciesSucceeded: true,
}) {
  return [
    [{ orchestrationId }],
    [{ status: "running", maxConcurrency: 2 }],
    [{ status: "active" }],
    [task],
  ];
}

describe("dispatchLocalWorkerOrchestrationTask", () => {
  beforeEach(() => {
    mockEnqueue.mockReset().mockResolvedValue({
      kind: "queued", jobId: "70000000-0000-4000-8000-000000000007", status: "queued",
    });
  });

  it("derives orchestration identity and locks orchestration, workspace and task in order", async () => {
    const client = clientWith([
      ...prefix(),
      [{ count: 0 }],
      [],
      [{ id: taskId }],
      [{ id: orchestrationId }],
    ], [1, 1, 1, 1, 1, 1, 1, 1]);

    await expect(dispatchLocalWorkerOrchestrationTask(client, input())).resolves.toEqual({
      kind: "queued",
      taskId,
      orchestrationId,
      jobId: "70000000-0000-4000-8000-000000000007",
      jobStatus: "queued",
      existing: false,
    });

    const query = (client as unknown as { query: ReturnType<typeof vi.fn> }).query;
    expect(query.mock.calls[0]?.[0]).toContain("SELECT orchestration_id");
    expect(query.mock.calls[1]?.[0]).toContain("FROM app.agent_orchestrations");
    expect(query.mock.calls[1]?.[0]).toContain("FOR UPDATE");
    expect(query.mock.calls[2]?.[0]).toContain("FROM app.workspaces");
    expect(query.mock.calls[2]?.[0]).toContain("FOR UPDATE");
    expect(query.mock.calls[3]?.[0]).toContain("FROM app.agent_tasks AS task");
    expect(query.mock.calls[3]?.[0]).toContain("FOR UPDATE OF task");
    expect(query.mock.calls[4]?.[0]).toContain("status IN ('running', 'ready')");
    expect(query.mock.calls[5]?.[0]).toContain("set_config('app.orchestration_actor_kind', 'user', true)");
    expect(query.mock.calls[6]?.[0]).toContain("SET status = 'ready'");
    expect(query.mock.calls[7]?.[0]).toContain("SET status = 'running'");
    expect(mockEnqueue).toHaveBeenCalledWith(client, expect.objectContaining({
      tenantId, workspaceId, taskId, snapshotId, executionGrantId: grantId, actorSubject,
      maxAttempts: 2,
    }));
  });

  it("does not enqueue a provider-lane task", async () => {
    const client = clientWith(prefix({ taskId, status: "queued", executionTarget: "provider", attemptCount: 0, maxAttempts: 2, dependenciesSucceeded: true }), [1, 1, 1, 1]);
    await expect(dispatchLocalWorkerOrchestrationTask(client, input())).resolves.toEqual({
      kind: "not-runnable", reason: "wrong-lane",
    });
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it("does not enqueue before all dependencies succeed", async () => {
    const client = clientWith(prefix({ taskId, status: "queued", executionTarget: "local_worker", attemptCount: 0, maxAttempts: 2, dependenciesSucceeded: false }), [1, 1, 1, 1]);
    await expect(dispatchLocalWorkerOrchestrationTask(client, input())).resolves.toEqual({
      kind: "not-runnable", reason: "dependencies-incomplete",
    });
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it("rejects a worker retry budget above the orchestration task's remaining attempts", async () => {
    const client = clientWith(prefix({ taskId, status: "queued", executionTarget: "local_worker", attemptCount: 1, maxAttempts: 2, dependenciesSucceeded: true }), [1, 1, 1, 1]);
    await expect(dispatchLocalWorkerOrchestrationTask(client, { ...input(), maxAttempts: 2 }))
      .rejects.toThrow(/cannot exceed the task's remaining attempt budget/);
    expect(mockEnqueue).not.toHaveBeenCalled();
    expect((client as unknown as { query: ReturnType<typeof vi.fn> }).query).toHaveBeenCalledTimes(4);
  });

  it("does not reserve a task when the shared orchestration concurrency budget is full", async () => {
    const client = clientWith([
      ...prefix(),
      [{ count: 2 }],
    ], [1, 1, 1, 1, 1]);
    await expect(dispatchLocalWorkerOrchestrationTask(client, input())).resolves.toEqual({
      kind: "capacity-full", taskId, orchestrationId,
    });
    expect(mockEnqueue).not.toHaveBeenCalled();
    expect((client as unknown as { query: ReturnType<typeof vi.fn> }).query).toHaveBeenCalledTimes(5);
  });

  it("rejects inactive workspaces before locking the task", async () => {
    const client = clientWith([
      [{ orchestrationId }],
      [{ status: "running", maxConcurrency: 2 }],
      [{ status: "suspended" }],
    ], [1, 1, 1]);
    await expect(dispatchLocalWorkerOrchestrationTask(client, input())).resolves.toEqual({
      kind: "not-runnable", reason: "workspace-inactive",
    });
    expect(mockEnqueue).not.toHaveBeenCalled();
    expect((client as unknown as { query: ReturnType<typeof vi.fn> }).query).toHaveBeenCalledTimes(3);
  });

  it("returns not-runnable when the task has no parent orchestration", async () => {
    const client = clientWith([[]], [0]);
    await expect(dispatchLocalWorkerOrchestrationTask(client, input())).resolves.toEqual({
      kind: "not-runnable", reason: "task-terminal",
    });
    expect(mockEnqueue).not.toHaveBeenCalled();
  });
});
