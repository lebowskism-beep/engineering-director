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
