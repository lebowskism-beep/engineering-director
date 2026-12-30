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

const GAME_DEVELOPMENT_PHASES: ProjectPlanPhase[] = [
  { name: "1. Reconnaissance and brief", tasks: ["Record the core fantasy, genre, audience, target platforms, controls, accessibility needs, visual/audio direction, and measurable definition of done.", "Inspect the repository, engine, current build, assets, licenses, dependencies, and project state; separate facts from assumptions."], acceptanceCriteria: ["The game brief, target environment, scope, constraints, and acceptance criteria are recorded.", "Existing project state and recovery options are understood."] },
  { name: "2. Technical and project audit", tasks: ["Audit engine/version, scenes, scripts, dependencies, build settings, input, rendering, save data, networking, and platform configuration.", "Record fragile systems, technical debt, performance risks, licensing concerns, known defects, and a reproducible baseline."], acceptanceCriteria: ["Architecture, risks, known-good baseline, and safe recovery path are documented.", "Baseline build and relevant tests have observed results."] },
  { name: "3. Stabilize the foundation", tasks: ["Resolve project structure, configuration, dependency, architecture, and build-pipeline blockers.", "Define system interfaces and establish versioned checkpoints before material changes."], acceptanceCriteria: ["The project opens and builds reproducibly in the declared environment.", "Foundation tests pass and working systems are preserved."] },
  { name: "4. Complete the core gameplay loop", tasks: ["Implement the minimum complete loop: input, player actions, game rules, feedback, win/lose/progression, restart, and required save/load.", "Greybox before expensive polish and keep the game playable at each milestone."], acceptanceCriteria: ["A player can launch, understand, play, complete or fail, and restart the core loop without developer intervention."] },
  { name: "5. Gameplay feel and direction", tasks: ["Tune controls, responsiveness, camera, physics, animation timing, difficulty, pacing, readability, and accessibility.", "Run structured playtest scenarios and record observed friction and design decisions."], acceptanceCriteria: ["The core loop meets defined feel and usability criteria.", "Unresolved playtest issues have severity and disposition."] },
  { name: "6. Visual and audio production", tasks: ["Produce the approved art direction, environments, characters/props, lighting, materials, VFX, animation, UI, sound, and music.", "Use Blender for 3D production and GIMP for raster/compositing/texture work; retain editable sources and validate assets in the target engine."], acceptanceCriteria: ["Representative gameplay scenes meet the approved visual/audio direction.", "Assets import and behave correctly in the target engine with provenance recorded."] },
  { name: "7. Performance optimization", tasks: ["Profile CPU, GPU, memory, frame time, loading, draw calls, shader cost, asset size, and networking on target hardware.", "Optimize measured bottlenecks and test supported lower-end configurations where applicable."], acceptanceCriteria: ["Explicit target performance and resource budgets are met or deviations are documented.", "Optimization is supported by before/after measurements."] },
  { name: "8. Comprehensive QA", tasks: ["Execute gameplay, UI, input, accessibility, save/load, progression, transitions, audio, graphics, offline/network, and platform-specific tests as applicable.", "Exercise edge cases, interruptions, disconnects, low storage, long sessions, and recovery."], acceptanceCriteria: ["The applicable QA matrix has observed results.", "Release-blocking defects are fixed; remaining defects are documented with severity and reproduction steps."] },
  { name: "9. Regression testing", tasks: ["Re-run unit, integration, gameplay, automation, performance, and end-to-end suites after material changes.", "Test the exact release-candidate commit and packaged artifact, not a nearby development state."], acceptanceCriteria: ["No known release-blocking regression remains.", "Evidence is tied to the exact commit and artifact digest."] },
  { name: "10. Release readiness", tasks: ["Review content completeness, licensing, privacy, security, platform requirements, accessibility, save migration, and distribution requirements.", "Prepare release notes, controls/tutorial guidance, known issues, recovery plan, and reproducible build instructions."], acceptanceCriteria: ["The release checklist is complete.", "Publication, store submission, production deployment, spending, and irreversible actions remain approval-gated."] },
  { name: "11. Final build and distribution", tasks: ["Produce the runnable package, editable project/source, required assets, and clear launch instructions; record versions, exact commit, bytes, SHA-256, logs, and test evidence.", "Install or launch the packaged artifact in a clean/representative target environment and exercise the primary player journey from first launch."], acceptanceCriteria: ["The packaged game works as designed on first use in the declared target environment.", "If physical-device or user validation remains, status is awaiting_user_validation rather than delivered."] },
];

function isGameDevelopmentRequest(input: ProjectPlanInput): boolean {
  const text = [input.projectName, input.objective, ...input.constraints].join(" ");
  const engineTarget = /\b(unity|unreal|godot)\b/i.test(text);
  const gameProductionTerm = /\b(video game|gameplay|playable game|playable prototype|game loop|level design|game mechanics|quest system|npc|multiplayer game|platformer|roguelike|rpg|fps)\b/i.test(text);
  const explicitGameAction = /\b(build|create|develop|make|design|prototype|implement)\b/i.test(text) && /\b(game|games)\b/i.test(text);
  return engineTarget || gameProductionTerm || (explicitGameAction && !/\bgame theory\b/i.test(text));
}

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
  const defaultPhases = isGameDevelopmentRequest(input) ? GAME_DEVELOPMENT_PHASES : DEFAULT_PHASES;
  const phases = validateAndNormalizePhases(input.phases ?? defaultPhases);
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
