import { defineTool } from "eve/tools";
import { z } from "zod";
import { createProjectPlan } from "../../src/planning/project-plan.js";

export default defineTool({
  description: "Create a structured, safety-gated engineering plan. This tool does not modify files or repositories.",
  inputSchema: z.object({
    projectName: z.string().min(1).max(120),
    objective: z.string().min(1).max(2000),
    repository: z.string().min(1).max(300),
    constraints: z.array(z.string().max(500)).max(30).default([]),
  }),
  execute(input) { return createProjectPlan(input); },
});
