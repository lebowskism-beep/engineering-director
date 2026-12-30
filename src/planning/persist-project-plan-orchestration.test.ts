import { describe, expect, it, vi } from "vitest";
import type { CreateOrchestrationInput, DurableOrchestrationStore } from "../orchestration/durable-orchestration-store.js";
import { createProjectPlan } from "./project-plan.js";
import { persistProjectPlanAsOrchestration } from "./persist-project-plan-orchestration.js";
import type { TaskModelPolicy } from "../orchestration/task-graph.js";

const plan = createProjectPlan({
  projectName: "Example",
  objective: "Deliver a dashboard",
  repository: "acme/dashboard",
  constraints: ["Do not deploy"],
});
const policy: TaskModelPolicy = {
  requiredCapabilities: ["text"],
  billingClass: "free-only",
  privacyClass: "project-confidential",
};

describe("persistProjectPlanAsOrchestration", () => {
  it("persists a scoped task graph and reports that execution has not started", async () => {
    const create = vi.fn(async (input: CreateOrchestrationInput) => ({
      orchestrationId: input.id,
      created: true,
      status: "queued",
    }));
    const store = { create } as unknown as Pick<DurableOrchestrationStore, "create">;
    let sequence = 0;
    const result = await persistProjectPlanAsOrchestration({
      plan,
      tenantId: "11111111-1111-4111-8111-111111111111",
      workspaceId: "22222222-2222-4222-8222-222222222222",
      userSubject: "verified-user",
      planVersion: "plan-v1",
      maxConcurrency: 3,
      modelPolicy: policy,
      projectRunIdempotencyKey: "request-brief-001",
      store,
      idFactory: () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`,
    });

    expect(create).toHaveBeenCalledTimes(1);
    const input = create.mock.calls[0]?.[0];
    if (!input) throw new Error("The durable store was not called with an orchestration input.");
    expect(input).toMatchObject({
      projectRun: { idempotencyKey: "request-brief-001" },
      tenantId: "11111111-1111-4111-8111-111111111111",
      workspaceId: "22222222-2222-4222-8222-222222222222",
      userSubject: "verified-user",
      maxConcurrency: 3,
      planVersion: "plan-v1",
      tasks: expect.any(Array),
    });
    expect(result).toEqual({
      orchestrationId: input.id,
      requestKey: "request-brief-001",
      taskCount: 9,
      phaseCount: 3,
      status: "queued",
      executionStarted: false,
      replayed: false,
    });
  });

  it("returns the original orchestration ID when a reviewed plan request is replayed", async () => {
    const originalId = "99999999-9999-4999-8999-999999999999";
    const store = {
      create: vi.fn(async (_input: CreateOrchestrationInput) => ({
        orchestrationId: originalId,
        created: false,
        status: "running",
      })),
    } as unknown as Pick<DurableOrchestrationStore, "create">;
    const result = await persistProjectPlanAsOrchestration({
      plan,
      tenantId: "11111111-1111-4111-8111-111111111111",
      workspaceId: "22222222-2222-4222-8222-222222222222",
      userSubject: "verified-user",
      planVersion: "plan-v1",
      maxConcurrency: 3,
      modelPolicy: policy,
      projectRunIdempotencyKey: "request-brief-001",
      store,
    });
    expect(result).toMatchObject({
      orchestrationId: originalId,
      requestKey: "request-brief-001",
      replayed: true,
      status: "running",
      executionStarted: true,
    });
  });

  it("does not report success when durable persistence fails", async () => {
    const store = {
      create: vi.fn(async () => { throw new Error("workspace membership revoked"); }),
    } as unknown as Pick<DurableOrchestrationStore, "create">;

    await expect(persistProjectPlanAsOrchestration({
      plan,
      tenantId: "11111111-1111-4111-8111-111111111111",
      workspaceId: "22222222-2222-4222-8222-222222222222",
      userSubject: "verified-user",
      planVersion: "plan-v1",
      maxConcurrency: 3,
      modelPolicy: policy,
      projectRunIdempotencyKey: "request-brief-002",
      store,
    })).rejects.toThrow("workspace membership revoked");
  });
});
