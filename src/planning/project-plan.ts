import { parseRepositoryTarget } from "../security/repository-target.js";

export interface ProjectPlanInput {
  projectName: string;
  objective: string;
  repository: string;
  constraints: string[];
}
export interface ProjectPlan {
  projectName: string;
  objective: string;
  repository: string;
  assumptions: string[];
  phases: Array<{ name: string; tasks: string[]; acceptanceCriteria: string[] }>;
  safetyGates: string[];
}
export function createProjectPlan(input: ProjectPlanInput): ProjectPlan {
  const projectName = input.projectName.trim();
  const objective = input.objective.trim();
  if (!projectName || !objective || !input.repository.trim()) {
    throw new Error("Project name, objective, and repository are required.");
  }
  const repository = parseRepositoryTarget(input.repository).canonical;
  return {
    projectName, objective, repository,
    assumptions: [
      "The existing repository is the source of truth.",
      "Current architecture and working behavior must be preserved unless explicitly changed.",
      "The plan will be refined after repository inspection.",
    ],
    phases: [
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
    ],
    safetyGates: [
      "No production deployment without explicit human authorization.",
      "No destructive operation without verified recovery and explicit approval.",
      "No external spending, credential changes, or sensitive data export without approval.",
      ...input.constraints.map((item) => item.trim()).filter(Boolean),
    ],
  };
}
