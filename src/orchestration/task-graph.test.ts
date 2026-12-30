import { describe, expect, it } from "vitest";
import {
  isModelCompatibleWithPolicy,
  retryTask,
  selectReadyTasks,
  taskAttemptIdempotencyKey,
  transitionTask,
  validateTaskGraph,
  type ModelCandidate,
  type OrchestrationTask,
  type TaskGraph,
} from "./task-graph.js";

function task(id: string, overrides: Partial<OrchestrationTask> = {}): OrchestrationTask {
  return {
    id,
    orchestrationId: "run-1",
    tenantId: "tenant-1",
    projectId: "project-1",
    role: "researcher",
    objective: `Research ${id}`,
    acceptanceCriteria: ["Return cited findings"],
    dependencies: [],
    status: "queued",
    attemptCount: 0,
    maxAttempts: 2,
    retryable: true,
    idempotencyKey: `idem-${id}`,
    modelPolicy: {
      requiredCapabilities: ["text"],
      billingClass: "free-only",
      privacyClass: "project-confidential",
    },
    ...overrides,
  };
}

describe("dependency-aware task orchestration", () => {
  it("accepts a valid DAG and rejects duplicate IDs, unknown dependencies, and cycles", () => {
    expect(validateTaskGraph({ tasks: [
      task("a"),
      task("b", { dependencies: ["a"] }),
    ] })).toEqual([]);

    expect(validateTaskGraph({ tasks: [
      task("a"),
      task("a"),
    ] })).toContain("duplicate_task_id:a");

    expect(validateTaskGraph({ tasks: [
      task("a", { dependencies: ["missing"] }),
    ] })).toContain("unknown_dependency:a:missing");

    expect(validateTaskGraph({ tasks: [
      task("a", { dependencies: ["b"] }),
      task("b", { dependencies: ["a"] }),
    ] })).toContain("task_graph_cycle");
  });

  it("rejects self-dependencies and cross-tenant or cross-project dependency edges", () => {
    expect(validateTaskGraph({ tasks: [
      task("a", { dependencies: ["a"] }),
    ] })).toContain("self_dependency:a");

    expect(validateTaskGraph({ tasks: [
      task("a"),
      task("b", { tenantId: "tenant-2", dependencies: ["a"] }),
    ] })).toContain("cross_scope_dependency:b:a");
  });

  it("keeps local-worker tasks out of the generic provider ready selector", () => {
    const graph: TaskGraph = { tasks: [
      task("provider"),
      task("local", { executionTarget: "local_worker" }),
    ] };
    expect(selectReadyTasks(graph, 2).map((item) => item.id)).toEqual(["provider"]);
    expect(validateTaskGraph({
      tasks: [task("invalid", { executionTarget: "remote-shell" as "provider" })],
    })).toContain("invalid_execution_target:invalid");
  });

  it("makes only dependency-satisfied tasks ready within the concurrency limit", () => {
    const graph: TaskGraph = { tasks: [
      task("root-1"),
      task("root-2"),
      task("child", { dependencies: ["root-1"] }),
      task("done", { status: "succeeded" }),
    ] };
    expect(selectReadyTasks(graph, 1).map((item) => item.id)).toEqual(["root-1"]);
    expect(selectReadyTasks(graph, 2).map((item) => item.id)).toEqual(["root-1", "root-2"]);
    expect(selectReadyTasks({
      tasks: graph.tasks.map((item) => item.id === "root-1" ? { ...item, status: "running", attemptCount: 1 } : item),
    }, 2).map((item) => item.id)).toEqual(["root-2"]);
  });

  it("blocks scheduling when the graph is invalid or concurrency is exhausted", () => {
    expect(selectReadyTasks({ tasks: [task("a", { dependencies: ["missing"] })] }, 4)).toEqual([]);
    expect(selectReadyTasks({ tasks: [task("a")] }, 0)).toEqual([]);
    expect(selectReadyTasks({
      tasks: [task("a", { status: "running", attemptCount: 1 })],
    }, 1)).toEqual([]);
  });

  it("validates task state transitions and increments attempts only when execution starts", () => {
    const queued = task("a");
    expect(transitionTask(queued, "succeeded")).toBeNull();
    const ready = transitionTask(queued, "ready");
    expect(ready?.status).toBe("ready");
    const running = transitionTask(ready!, "running");
    expect(running).toMatchObject({ status: "running", attemptCount: 1 });
    expect(transitionTask(running!, "succeeded")?.status).toBe("succeeded");
    expect(transitionTask(transitionTask(running!, "succeeded")!, "running")).toBeNull();
  });

  it("bounds retries and provides attempt-scoped idempotency keys", () => {
    const failed = task("a", { status: "failed", attemptCount: 1 });
    const queued = retryTask(failed);
    expect(queued?.status).toBe("queued");
    const ready = transitionTask(queued!, "ready");
    expect(transitionTask(ready!, "running")?.attemptCount).toBe(2);
    expect(taskAttemptIdempotencyKey(queued!)).toBe("idem-a:attempt:1");
    expect(retryTask(task("exhausted", {
      status: "failed",
      attemptCount: 2,
      maxAttempts: 2,
    }))).toBeNull();
    expect(retryTask(task("non-retryable", {
      status: "failed",
      retryable: false,
    }))).toBeNull();
  });

  it("enforces capability, privacy, latency, and free-only billing constraints", () => {
    const policy = task("a").modelPolicy;
    const freeModel: ModelCandidate = {
      provider: "groq",
      model: "openai/gpt-oss-120b",
      capabilities: ["text", "tools"],
      billing: "free" as const,
      privacyClasses: ["public", "project-confidential"],
      estimatedLatencyMs: 900,
    };
    expect(isModelCompatibleWithPolicy(freeModel, policy)).toBe(true);
    expect(isModelCompatibleWithPolicy({
      ...freeModel,
      billing: "paid",
    }, policy)).toBe(false);
    expect(isModelCompatibleWithPolicy({
      ...freeModel,
      privacyClasses: ["public"],
    }, policy)).toBe(false);
    expect(isModelCompatibleWithPolicy({
      ...freeModel,
      capabilities: ["vision"],
    }, policy)).toBe(false);
    expect(isModelCompatibleWithPolicy({
      ...freeModel,
      estimatedLatencyMs: 5000,
    }, { ...policy, maxLatencyMs: 1000 })).toBe(false);
    expect(isModelCompatibleWithPolicy({
      ...freeModel,
      estimatedLatencyMs: undefined,
    }, { ...policy, maxLatencyMs: 1000 })).toBe(false);
    expect(isModelCompatibleWithPolicy({
      ...freeModel,
      estimatedLatencyMs: Number.NaN,
    }, { ...policy, maxLatencyMs: 1000 })).toBe(false);
    expect(isModelCompatibleWithPolicy(freeModel, {
      ...policy,
      maxLatencyMs: Number.POSITIVE_INFINITY,
    })).toBe(false);
  });
});
