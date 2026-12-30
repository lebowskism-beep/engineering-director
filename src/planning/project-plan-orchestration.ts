import { randomUUID } from "node:crypto";
import type { CreateOrchestrationInput } from "../orchestration/durable-orchestration-store.js";
import type { OrchestrationTask, SpecialistRole, TaskModelPolicy } from "../orchestration/task-graph.js";
import type { ProjectPlan } from "./project-plan.js";

export interface ProjectPlanOrchestrationOptions {
  orchestrationId?: string;
  tenantId: string;
  workspaceId: string;
  userSubject: string;
  planVersion: string;
  maxConcurrency: number;
  modelPolicy: TaskModelPolicy;
  maxAttempts?: number;
  idFactory?: () => string;
  /** Caller-supplied retry key for the user's project-run creation request. */
  projectRunIdempotencyKey?: string;
  sourceRevision?: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requiredCapabilitiesForRole(role: SpecialistRole): TaskModelPolicy["requiredCapabilities"] {
  switch (role) {
    case "developer":
    case "refactoring-specialist":
    case "debugger":
      return ["coding", "tools"];
    case "test-engineer":
    case "security-engineer":
    case "independent-reviewer":
      return ["coding", "tools"];
    case "release-engineer":
      return ["tools"];
    case "architect":
      return ["text", "long-context"];
    case "researcher":
      return ["text"];
  }
}

function resolveRole(phaseName: string, taskDescription: string): SpecialistRole {
  const task = taskDescription.toLowerCase();
  if (/independent review|review implementation|review diff/.test(task)) return "independent-reviewer";
  if (/security|threat|permission|authorization/.test(task)) return "security-engineer";
  // Architecture discovery tasks often mention test commands as an inspection
  // target. Resolve their primary purpose before the broader test-task matcher.
  if (/architecture|module boundaries|repository structure/.test(task)) return "architect";
  if (/test|validate|verification|smoke/.test(task)) return "test-engineer";
  if (/inspect|research|identify/.test(task)) return "researcher";
  if (/release|deploy|delivery/.test(task)) return "release-engineer";
  if (/refactor/.test(task)) return "refactoring-specialist";
  if (/debug|failure|regression/.test(task)) return "debugger";
  if (/inspect|protect/i.test(phaseName)) return "architect";
  if (/validate|deliver/i.test(phaseName)) return "test-engineer";
  return "developer";
}

/**
 * Converts the current static project-plan format into a durable-store create
 * request. It creates task data only; persistence and execution remain the
 * responsibility of the authorized orchestration service.
 */
export function createProjectPlanOrchestrationInput(
  plan: ProjectPlan,
  options: ProjectPlanOrchestrationOptions,
): CreateOrchestrationInput {
  const idFactory = options.idFactory ?? randomUUID;
  const orchestrationId = options.orchestrationId ?? idFactory();
  const maxAttempts = options.maxAttempts ?? 2;
  const generatedIds = new Set<string>([orchestrationId]);

  if (!UUID_PATTERN.test(orchestrationId)) {
    throw new Error("Orchestration and task identifiers must be UUIDs.");
  }
  if (!plan.projectName.trim() || !plan.objective.trim() || !plan.repository.trim()) {
    throw new Error("A complete project plan is required.");
  }
  if (!options.tenantId.trim() || !options.workspaceId.trim() || !options.userSubject.trim()) {
    throw new Error("Authenticated tenant, workspace, and user scope are required.");
  }
  if (!options.planVersion.trim() || options.planVersion.length > 100) {
    throw new Error("A bounded plan version is required.");
  }
  if (!Number.isInteger(options.maxConcurrency) || options.maxConcurrency < 1 || options.maxConcurrency > 32) {
    throw new Error("Orchestration concurrency must be between 1 and 32.");
  }
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) {
    throw new Error("Task attempts must be between 1 and 10.");
  }
  if (!options.modelPolicy || !Array.isArray(options.modelPolicy.requiredCapabilities) ||
      options.modelPolicy.requiredCapabilities.length === 0) {
    throw new Error("An explicit model and privacy policy is required.");
  }
  if (!Array.isArray(plan.safetyGates) || plan.safetyGates.length === 0 ||
      plan.safetyGates.length > 50 ||
      plan.safetyGates.some((gate) => typeof gate !== "string" || !gate.trim() || gate.length > 1000)) {
    throw new Error("Project-plan safety gates must be non-empty, bounded strings.");
  }
  if (!Array.isArray(plan.phases) || plan.phases.length === 0 ||
      plan.phases.some((phase) => !phase.name.trim() || phase.tasks.length === 0 ||
        phase.tasks.some((task) => !task.trim()) ||
        phase.acceptanceCriteria.length === 0 ||
        phase.acceptanceCriteria.some((criterion) => !criterion.trim()))) {
    throw new Error("Every project-plan phase must contain tasks and acceptance criteria.");
  }

  // Global safety constraints must survive plan conversion and reach every
  // eventual worker and independent verifier as explicit acceptance criteria.
  const safetyAcceptanceCriteria = plan.safetyGates.map((gate) => `Plan safety gate: ${gate}`);

  const tasks: OrchestrationTask[] = [];
  let previousPhaseTaskIds: string[] = [];
  let index = 0;

  for (const phase of plan.phases) {
    const phaseTaskIds: string[] = [];
    for (const description of phase.tasks) {
      const id = idFactory();
      if (!UUID_PATTERN.test(id) || generatedIds.has(id)) {
        throw new Error("Orchestration and task identifiers must be unique UUIDs.");
      }
      generatedIds.add(id);
      phaseTaskIds.push(id);
      const acceptanceCriteria = [...phase.acceptanceCriteria, ...safetyAcceptanceCriteria];
      if (acceptanceCriteria.length > 50 ||
          new TextEncoder().encode(JSON.stringify(acceptanceCriteria)).byteLength > 10_000) {
        throw new Error("Combined phase criteria and plan safety gates exceed durable task limits.");
      }
      const role = resolveRole(phase.name, description);
      const requiredCapabilities = [...new Set([
        ...options.modelPolicy.requiredCapabilities,
        ...requiredCapabilitiesForRole(role),
      ])];
      tasks.push({
        id,
        orchestrationId,
        tenantId: options.tenantId,
        projectId: options.workspaceId,
        role,
        objective: `[${phase.name}] ${description}`,
        acceptanceCriteria,
        dependencies: [...previousPhaseTaskIds],
        status: "queued",
        attemptCount: 0,
        maxAttempts,
        retryable: true,
        idempotencyKey: `${options.planVersion}:task:${index++}`,
        modelPolicy: {
          ...options.modelPolicy,
          requiredCapabilities,
        },
      });
    }
    previousPhaseTaskIds = phaseTaskIds;
  }

  if (tasks.length > 200) {
    throw new Error("Project plan exceeds the durable orchestration limit of 200 tasks.");
  }

  const projectAcceptanceCriteria = [...new Set([
    ...plan.phases.flatMap((phase) => phase.acceptanceCriteria),
    ...safetyAcceptanceCriteria,
  ])];
  if (projectAcceptanceCriteria.length < 1 || projectAcceptanceCriteria.length > 200 ||
      new TextEncoder().encode(JSON.stringify(projectAcceptanceCriteria)).byteLength > 16_384) {
    throw new Error("Project-run acceptance criteria exceed durable storage bounds.");
  }

  return {
    id: orchestrationId,
    tenantId: options.tenantId,
    projectRun: {
      projectName: plan.projectName,
      objective: plan.objective,
      brief: {
        projectName: plan.projectName,
        objective: plan.objective,
        repository: plan.repository,
        assumptions: plan.assumptions,
        safetyGates: plan.safetyGates,
      },
      planSnapshot: {
        projectName: plan.projectName,
        objective: plan.objective,
        repository: plan.repository,
        phases: plan.phases,
        assumptions: plan.assumptions,
        safetyGates: plan.safetyGates,
      },
      acceptanceCriteria: projectAcceptanceCriteria,
      idempotencyKey: options.projectRunIdempotencyKey ?? orchestrationId,
      sourceRevision: options.sourceRevision ?? null,
    },
    workspaceId: options.workspaceId,
    userSubject: options.userSubject,
    maxConcurrency: options.maxConcurrency,
    planVersion: options.planVersion,
    tasks,
    expectedRepository: plan.repository,
    requireStableWorkspace: true,
  };
}
