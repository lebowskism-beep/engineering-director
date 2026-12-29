import type { DurableOrchestrationStore } from "../orchestration/durable-orchestration-store.js";
import type { TaskModelPolicy } from "../orchestration/task-graph.js";
import type { ProjectPlan } from "./project-plan.js";
import { createProjectPlanOrchestrationInput } from "./project-plan-orchestration.js";

export interface PersistProjectPlanInput {
  plan: ProjectPlan;
  tenantId: string;
  workspaceId: string;
  userSubject: string;
  planVersion: string;
  maxConcurrency: number;
  modelPolicy: TaskModelPolicy;
  projectRunIdempotencyKey: string;
  store: Pick<DurableOrchestrationStore, "create">;
  idFactory?: () => string;
}

export interface PersistedProjectPlan {
  orchestrationId: string;
  requestKey: string;
  taskCount: number;
  phaseCount: number;
  status: string;
  executionStarted: boolean;
  replayed: boolean;
}

/**
 * Persist a plan through the durable store's authenticated workspace checks.
 * This function creates queued work only; it does not claim tasks or invoke agents.
 */
export async function persistProjectPlanAsOrchestration(
  input: PersistProjectPlanInput,
): Promise<PersistedProjectPlan> {
  const orchestration = createProjectPlanOrchestrationInput(input.plan, {
    tenantId: input.tenantId,
    workspaceId: input.workspaceId,
    userSubject: input.userSubject,
    planVersion: input.planVersion,
    maxConcurrency: input.maxConcurrency,
    modelPolicy: input.modelPolicy,
    projectRunIdempotencyKey: input.projectRunIdempotencyKey,
    ...(input.idFactory ? { idFactory: input.idFactory } : {}),
  });

  const persisted = await input.store.create(orchestration);

  return {
    orchestrationId: persisted.orchestrationId,
    requestKey: input.projectRunIdempotencyKey,
    replayed: !persisted.created,
    taskCount: orchestration.tasks.length,
    phaseCount: input.plan.phases.length,
    status: persisted.status,
    executionStarted: persisted.status !== "queued" && persisted.status !== "waiting_for_approval",
  };
}
