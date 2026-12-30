import { parseRepositoryTarget } from "../security/repository-target.js";

export interface ProjectPlanPhase {
  name: string;
  tasks: string[];
  acceptanceCriteria: string[];
}

export interface ProjectPlanInput {
  projectName: string;
  objective: string;
  repository: string;
  constraints: string[];
  /** Optional model-decomposed phases in prerequisite order. */
  phases?: ProjectPlanPhase[];
}

export interface ProjectPlan {
  projectName: string;
  objective: string;
  repository: string;
  assumptions: string[];
  phases: ProjectPlanPhase[];
  safetyGates: string[];
}

const DEFAULT_PHASES: ProjectPlanPhase[] = [
  {
    name: "Inspect and protect",
    tasks: [
      "Inspect repository tree, manifests, documentation, and Git state.",
      "Identify architecture, test commands, and deployment constraints.",
      "Establish and verify a recoverable checkpoint before risky work.",
    ],
    acceptanceCriteria: [
      "Repository structure and current behavior are understood.",
      "A recovery point is verified.",
      "Risks and unknowns are documented.",
    ],
  },
  {
    name: "Design and implement",
    tasks: [
      "Define interfaces, affected modules, dependencies, and acceptance criteria.",
      "Implement the smallest coherent change.",
      "Add or update tests and project documentation.",
    ],
    acceptanceCriteria: [
      "Changes are focused and maintainable.",
      "Existing behavior is preserved or intentionally changed.",
      "New behavior has testable acceptance criteria.",
    ],
  },
  {
    name: "Validate and deliver",
    tasks: [
      "Run typecheck, tests, build, and relevant browser or security checks.",
      "Obtain independent review and resolve material findings.",
      "Commit verified work and report results and limitations.",
    ],
    acceptanceCriteria: [
      "All required checks have observed results.",
      "No unresolved critical security or data-integrity issue remains.",
      "The report distinguishes passed, failed, and unperformed checks.",
    ],
  },
];

function validateAndNormalizePhases(phases: ProjectPlanPhase[]): ProjectPlanPhase[] {
  if (!Array.isArray(phases) || phases.length < 1 || phases.length > 20) {
    throw new Error("A project plan must contain between 1 and 20 ordered phases.");
  }
  let totalTasks = 0;
  return phases.map((phase, index) => {
    if (!phase || typeof phase.name !== "string" || !phase.name.trim() || phase.name.length > 120) {
      throw new Error(`Project-plan phase ${index + 1} requires a bounded name.`);
    }
    if (!Array.isArray(phase.tasks) || phase.tasks.length < 1 || phase.tasks.length > 30) {
      throw new Error(`Project-plan phase ${index + 1} must contain between 1 and 30 tasks.`);
    }
    if (!Array.isArray(phase.acceptanceCriteria) ||
        phase.acceptanceCriteria.length < 1 || phase.acceptanceCriteria.length > 50) {
      throw new Error(`Project-plan phase ${index + 1} must contain between 1 and 50 acceptance criteria.`);
    }
    const tasks = phase.tasks.map((task) => {
      if (typeof task !== "string" || !task.trim() || task.length > 500) {
        throw new Error(`Project-plan phase ${index + 1} contains an invalid task.`);
      }
      return task.trim();
    });
    const acceptanceCriteria = phase.acceptanceCriteria.map((criterion) => {
      if (typeof criterion !== "string" || !criterion.trim() || criterion.length > 1_000) {
        throw new Error(`Project-plan phase ${index + 1} contains an invalid acceptance criterion.`);
      }
      return criterion.trim();
    });
    totalTasks += tasks.length;
    if (totalTasks > 200) {
      throw new Error("Project plan exceeds the durable orchestration limit of 200 tasks.");
    }
    return { name: phase.name.trim(), tasks, acceptanceCriteria };
  });
}

export function createProjectPlan(input: ProjectPlanInput): ProjectPlan {
  const projectName = input.projectName.trim();
  const objective = input.objective.trim();
  if (!projectName || !objective || !input.repository.trim()) {
    throw new Error("Project name, objective, and repository are required.");
  }
  const repository = parseRepositoryTarget(input.repository).canonical;
  const phases = validateAndNormalizePhases(input.phases ?? DEFAULT_PHASES);
  return {
    projectName, objective, repository,
    assumptions: [
      "The existing repository is the source of truth.",
      "Current architecture and working behavior must be preserved unless explicitly changed.",
      "Phase order is prerequisite order; tasks within a phase are independent candidates for parallel execution.",
      "The plan must be refined after repository inspection when new evidence changes its dependencies.",
    ],
    phases,
    safetyGates: [
      "No production deployment without explicit human authorization.",
      "No destructive operation without verified recovery and explicit approval.",
      "No external spending, credential changes, or sensitive data export without approval.",
      ...input.constraints.map((item) => item.trim()).filter(Boolean),
    ],
  };
}
