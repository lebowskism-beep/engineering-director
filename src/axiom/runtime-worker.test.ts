import { describe, expect, it, vi } from "vitest";
import { AxiomRuntimeWorker } from "./runtime-worker.js";

const task = {
  grantId: "30000000-0000-4000-8000-000000000003",
  protocolVersion: 1 as const,
  messageType: "task_request" as const,
  taskId: "10000000-0000-4000-8000-000000000001",
  correlationId: "20000000-0000-4000-8000-000000000002",
  idempotencyKey: "40000000-0000-4000-8000-000000000004",
  prompt: "Summarize the supplied runtime state.",
  issuedAt: 1_800_000_000_000,
  expiresAt: 1_800_000_300_000,
};

const taskDelivery = {
  deliveryId: "50000000-0000-4000-8000-000000000005",
  messageId: "60000000-0000-4000-8000-000000000006",
  grantId: task.grantId,
  correlationId: task.correlationId,
  leaseToken: "a".repeat(72),
  fencingGeneration: 1,
  messageExpiresAt: "2027-01-01T00:00:00.000Z",
  leaseExpiresAt: "2026-12-31T23:05:00.000Z",
  task,
};

describe("AxiomRuntimeWorker", () => {
  it("executes a Nova task locally and submits the correlated result", async () => {
    const result = {
      protocolVersion: 1 as const,
      messageType: "task_result" as const,
      taskId: task.taskId,
      correlationId: task.correlationId,
      status: "succeeded" as const,
      output: "Local Qwen completed the task.",
      runtimeVersion: "0.1.0",
      model: "qwen35-9b-8k:latest",
      completedAt: task.issuedAt + 2_000,
    };
    const client = {
      pollInbox: vi.fn().mockResolvedValue(taskDelivery),
      completeTask: vi.fn().mockResolvedValue(task.taskId),
      acknowledge: vi.fn(),
    };
    const executor = { execute: vi.fn().mockResolvedValue(result) };
    const worker = new AxiomRuntimeWorker({
      client: client as never,
      executor: executor as never,
      grantId: task.grantId,
      runtimeVersion: "0.1.0",
      model: "qwen35-9b-8k:latest",
    });

    await expect(worker.runOnce()).resolves.toEqual({
      kind: "task_completed",
      taskId: task.taskId,
      status: "succeeded",
    });
    expect(executor.execute).toHaveBeenCalledWith(task, undefined);
    expect(client.completeTask).toHaveBeenCalledWith({
      grantId: task.grantId,
      deliveryId: taskDelivery.deliveryId,
      leaseToken: taskDelivery.leaseToken,
      fencingGeneration: 1,
    }, result, undefined);
    expect(client.acknowledge).not.toHaveBeenCalled();
  });

  it("records a bounded failure result instead of acknowledging a failed task", async () => {
    const client = {
      pollInbox: vi.fn().mockResolvedValue(taskDelivery),
      completeTask: vi.fn().mockImplementation(async (_lease, result) => {
        expect(result.status).toBe("failed");
        expect(result.error).toMatch(/model unavailable/);
        return task.taskId;
      }),
      acknowledge: vi.fn(),
    };
    const executor = { execute: vi.fn().mockRejectedValue(new Error("model unavailable")) };
    const worker = new AxiomRuntimeWorker({
      client: client as never,
      executor: executor as never,
      grantId: task.grantId,
      runtimeVersion: "0.1.0",
      model: "qwen35-9b-8k:latest",
      now: () => task.issuedAt + 3_000,
    });

    await expect(worker.runOnce()).resolves.toMatchObject({ kind: "task_completed", status: "failed" });
    expect(client.acknowledge).not.toHaveBeenCalled();
  });

  it("returns idle when no mailbox delivery exists", async () => {
    const client = { pollInbox: vi.fn().mockResolvedValue(null) };
    const worker = new AxiomRuntimeWorker({
      client: client as never,
      executor: {} as never,
      grantId: task.grantId,
      runtimeVersion: "0.1.0",
      model: "qwen35-9b-8k:latest",
    });
    await expect(worker.runOnce()).resolves.toEqual({ kind: "idle" });
  });
});
