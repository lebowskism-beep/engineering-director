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
