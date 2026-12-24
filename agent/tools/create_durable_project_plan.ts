import { defineTool } from "eve/tools";
import { z } from "zod";
import { requireWorkspaceCaller } from "../../src/auth/tenant-caller.js";
import { withDatabaseTransaction } from "../../src/db/transaction.js";
import { getWorkspaceDatabaseRevisionState } from "../../src/db/workspaces.js";
import { createDurableOrchestrationStore } from "../../src/orchestration/durable-orchestration-store.js";
import { createProjectPlan } from "../../src/planning/project-plan.js";
import { persistProjectPlanAsOrchestration } from "../../src/planning/persist-project-plan-orchestration.js";

export default defineTool({
  description: "Create a structured engineering plan and persist its tasks as a tenant- and workspace-scoped durable orchestration. This queues work only. It does not assign agents, execute code, approve paid models, or deploy.",
  inputSchema: z.object({
    projectName: z.string().trim().min(1).max(120),
    objective: z.string().trim().min(1).max(2000),
    repository: z.string().trim().min(1).max(300),
    constraints: z.array(z.string().trim().max(500)).max(30).default([]),
    maxConcurrency: z.number().int().min(1).max(8).default(3),
  }),
  async execute(input, ctx) {
    const caller = requireWorkspaceCaller(ctx);
    const workspace = await withDatabaseTransaction((client) =>
      getWorkspaceDatabaseRevisionState(client, caller.tenantId, caller.workspaceId, caller.userSubject),
    );
    if (!workspace.stable || workspace.leaseValid !== null) {
      throw new Error("The selected workspace has an active or unresolved operation. Wait for it to finish before queueing a project plan.");
    }
    const plan = createProjectPlan({
      projectName: input.projectName,
      objective: input.objective,
      repository: input.repository,
      constraints: input.constraints,
    });
    if (plan.repository !== workspace.repository) {
      throw new Error("The plan repository must match the selected workspace repository.");
    }
    const store = createDurableOrchestrationStore(withDatabaseTransaction);
    const persisted = await persistProjectPlanAsOrchestration({
      plan,
      tenantId: caller.tenantId,
      workspaceId: caller.workspaceId,
      userSubject: caller.userSubject,
      planVersion: "project-plan-v1",
      maxConcurrency: input.maxConcurrency,
      modelPolicy: {
        requiredCapabilities: ["text"],
        billingClass: "free-only",
        privacyClass: "project-confidential",
      },
      store,
    });

    return {
      ...persisted,
      repository: plan.repository,
      nextStep: "The task graph is durably queued. Agent assignment and execution are not enabled by this tool yet.",
    };
  },
});
