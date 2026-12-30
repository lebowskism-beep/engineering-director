import { describe, expect, it } from "vitest";
import { createProjectPlan } from "./project-plan.js";

describe("createProjectPlan", () => {
  it("creates a phased plan with a canonical repository target", () => {
    const plan = createProjectPlan({
      projectName: "Example",
      objective: "Add a dashboard",
      repository: "https://github.com/acme/app.git",
      constraints: ["Do not deploy"],
    });
    expect(plan.repository).toBe("acme/app");
    expect(plan.phases).toHaveLength(3);
    expect(plan.safetyGates).toContain("Do not deploy");
  });

  it("preserves a model-decomposed prerequisite order and validates phase bounds", () => {
    const phases = [
      {
        name: "Inspect security boundary",
        tasks: ["Map current auth and tenant boundaries", "Identify existing authorization tests"],
        acceptanceCriteria: ["Current boundary is documented"],
      },
      {
        name: "Implement repair grant",
        tasks: ["Add trusted defect grant", "Integrate the workspace write gate"],
        acceptanceCriteria: ["Only defect-scoped writes are authorized"],
      },
      {
        name: "Verify end to end",
        tasks: ["Add regression tests", "Run browser E2E and inspect evidence"],
        acceptanceCriteria: ["The reported defect is reproduced and fixed"],
      },
    ];
    const plan = createProjectPlan({
      projectName: "Self repair",
      objective: "Repair Apprentice defects autonomously",
      repository: "acme/app",
      constraints: ["No paid execution"],
      phases,
    });
    expect(plan.phases).toEqual(phases);
    expect(plan.assumptions).toContain(
      "Phase order is prerequisite order; tasks within a phase are independent candidates for parallel execution.",
    );

    expect(() => createProjectPlan({
      projectName: "Invalid",
      objective: "Invalid plan",
      repository: "acme/app",
      constraints: [],
      phases: [{ name: "Empty", tasks: [], acceptanceCriteria: ["Done"] }],
    })).toThrow("must contain between 1 and 30 tasks");
  });

  it("rejects more than 200 tasks across ordered phases", () => {
    const phases = Array.from({ length: 7 }, (_, index) => ({
      name: "Phase " + index,
      tasks: Array.from({ length: 30 }, (_, taskIndex) => "Task " + taskIndex),
      acceptanceCriteria: ["Complete the phase"],
    }));
    expect(() => createProjectPlan({
      projectName: "Oversized",
      objective: "Too many tasks",
      repository: "acme/app",
      constraints: [],
      phases,
    })).toThrow("exceeds the durable orchestration limit of 200 tasks");
  });

  it("uses the complete 11-stage production workflow for game projects by default", () => {
    const plan = createProjectPlan({
      projectName: "Last Cast",
      objective: "Build a playable 3D fishing game in Unity",
      repository: "acme/last-cast",
      constraints: ["$0-only execution"],
    });
    expect(plan.phases).toHaveLength(11);
    expect(plan.phases.map((phase) => phase.name)).toEqual([
      "1. Reconnaissance and brief",
      "2. Technical and project audit",
      "3. Stabilize the foundation",
      "4. Complete the core gameplay loop",
      "5. Gameplay feel and direction",
      "6. Visual and audio production",
      "7. Performance optimization",
      "8. Comprehensive QA",
      "9. Regression testing",
      "10. Release readiness",
      "11. Final build and distribution",
    ]);
    expect(plan.phases[10]?.acceptanceCriteria).toContain(
      "The packaged game works as designed on first use in the declared target environment.",
    );
  });

  it("keeps the compact default workflow for non-game projects", () => {
    const plan = createProjectPlan({
      projectName: "Dashboard",
      objective: "Build an analytics dashboard",
      repository: "acme/dashboard",
      constraints: [],
    });
    expect(plan.phases).toHaveLength(3);
  });

  it("does not mistake game theory projects for video game production", () => {
    const plan = createProjectPlan({
      projectName: "Game Theory Dashboard",
      objective: "Build an analytics dashboard for game theory research",
      repository: "acme/game-theory",
      constraints: [],
    });
    expect(plan.phases).toHaveLength(3);
  });

  it("rejects a non-GitHub repository URL", () => {
    expect(() => createProjectPlan({
      projectName: "Example",
      objective: "Add a dashboard",
      repository: "https://evil.example/acme/app",
      constraints: [],
    })).toThrow("Only HTTPS URLs on github.com are accepted.");
  });

  it("rejects missing project requirements", () => {
    expect(() => createProjectPlan({
      projectName: " ",
      objective: "Build",
      repository: "acme/app",
      constraints: [],
    })).toThrow("Project name, objective, and repository are required.");
  });
});
