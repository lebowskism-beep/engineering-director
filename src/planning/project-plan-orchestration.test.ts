import { describe, expect, it } from "vitest";
import { createProjectPlan } from "./project-plan.js";
import { createProjectPlanOrchestrationInput } from "./project-plan-orchestration.js";
import type { TaskModelPolicy } from "../orchestration/task-graph.js";

const plan = createProjectPlan({
  projectName: "Example",
  objective: "Deliver a dashboard",
  repository: "acme/dashboard",
  constraints: ["Do not deploy"],
});

const options = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  userSubject: "user@example.test",
  planVersion: "plan-v1",
  maxConcurrency: 3,
  modelPolicy: {
    requiredCapabilities: ["text"],
    billingClass: "free-only",
    privacyClass: "project-confidential",
  } satisfies TaskModelPolicy,
};

describe("createProjectPlanOrchestrationInput", () => {
  it("maps plan tasks into a scoped durable graph with phase barriers", () => {
    let sequence = 0;
    const input = createProjectPlanOrchestrationInput(plan, {
      ...options,
      idFactory: () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`,
    });

    expect(input.tasks).toHaveLength(9);
    expect(input.tasks.every((task) =>
      task.orchestrationId === input.id &&
      task.tenantId === options.tenantId &&
      task.projectId === options.workspaceId &&
      task.status === "queued" &&
      task.attemptCount === 0 &&
      task.maxAttempts === 2 &&
      task.retryable,
    )).toBe(true);

    const firstPhase = input.tasks.slice(0, 3);
    const secondPhase = input.tasks.slice(3, 6);
    const thirdPhase = input.tasks.slice(6, 9);
    expect(firstPhase.every((task) => task.dependencies.length === 0)).toBe(true);
    expect(secondPhase.every((task) =>
      task.dependencies.length === 3 &&
      firstPhase.every((prior) => task.dependencies.includes(prior.id)),
    )).toBe(true);
    expect(thirdPhase.every((task) =>
      task.dependencies.length === 3 &&
      secondPhase.every((prior) => task.dependencies.includes(prior.id)),
    )).toBe(true);

    expect(input.tasks.find((task) => task.objective.includes("Obtain independent review"))?.role)
      .toBe("independent-reviewer");
    expect(input.tasks.every((task) =>
      task.modelPolicy.billingClass === "free-only" &&
      task.modelPolicy.privacyClass === "project-confidential",
    )).toBe(true);
    expect(input.tasks.every((task) =>
      task.acceptanceCriteria.includes("Plan safety gate: Do not deploy") &&
      task.acceptanceCriteria.includes("Plan safety gate: No production deployment without explicit human authorization."),
    )).toBe(true);
    expect(new Set(input.tasks.map((task) => task.idempotencyKey)).size).toBe(input.tasks.length);
  });

  it("requires an explicit model policy and valid concurrency", () => {
    expect(() => createProjectPlanOrchestrationInput(plan, {
      ...options,
      modelPolicy: { requiredCapabilities: [], billingClass: "free-only", privacyClass: "public" },
    })).toThrow("An explicit model and privacy policy is required.");

    expect(() => createProjectPlanOrchestrationInput(plan, {
      ...options,
      maxConcurrency: 0,
    })).toThrow("Orchestration concurrency must be between 1 and 32.");
  });

  it("rejects invalid or duplicate generated UUIDs", () => {
    expect(() => createProjectPlanOrchestrationInput(plan, {
      ...options,
      orchestrationId: "not-a-uuid",
      idFactory: () => "00000000-0000-4000-8000-000000000001",
    })).toThrow("Orchestration and task identifiers must be UUIDs.");

    let sequence = 0;
    const duplicateId = "00000000-0000-4000-8000-000000000001";
    expect(() => createProjectPlanOrchestrationInput(plan, {
      ...options,
      idFactory: () => sequence++ === 0 ? duplicateId : duplicateId,
    })).toThrow("Orchestration and task identifiers must be unique UUIDs.");
  });

  it("rejects safety constraints that exceed durable acceptance-criteria storage bounds", () => {
    const oversizedPlan = createProjectPlan({
      projectName: "Large constraints",
      objective: "Validate storage bounds",
      repository: "acme/dashboard",
      constraints: Array.from({ length: 30 }, (_, index) => `Constraint ${index}: ${"x".repeat(480)}`),
    });
    expect(() => createProjectPlanOrchestrationInput(oversizedPlan, options))
      .toThrow("Combined phase criteria and plan safety gates exceed durable task limits.");
  });

  it("rejects malformed project-plan safety gates", () => {
    const invalidPlan = { ...plan, safetyGates: ["", "x".repeat(1001)] };
    expect(() => createProjectPlanOrchestrationInput(invalidPlan, options))
      .toThrow("Project-plan safety gates must be non-empty, bounded strings.");
  });

  it("rejects empty phase acceptance criteria", () => {
    const invalidPlan = { ...plan, phases: [{ ...plan.phases[0], acceptanceCriteria: [] }] };
    expect(() => createProjectPlanOrchestrationInput(invalidPlan, options))
      .toThrow("Every project-plan phase must contain tasks and acceptance criteria.");
  });
});
