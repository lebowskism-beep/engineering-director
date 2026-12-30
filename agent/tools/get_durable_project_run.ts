import { defineTool } from "eve/tools";
import { z } from "zod";
import { requireWorkspaceCaller } from "../../src/auth/tenant-caller.js";
import { requireExternalAgentGrantIfNeeded } from "../../src/auth/external-agent-grants.js";
import { withAuthenticatedWorkspaceTransaction } from "../../src/db/workspace-transaction.js";
import { createDurableOrchestrationStore } from "../../src/orchestration/durable-orchestration-store.js";
import { resolveAgentModelRoutingMode } from "../lib/direct-models.js";

export default defineTool({
  description: "Retrieve the saved brief, immutable execution plan, acceptance criteria, lifecycle status, and task counts for a durable project run in the currently authenticated workspace. Use when the user asks what is being built, what was agreed, what the plan contains, or how a particular project run is progressing. Read-only. Project-confidential records are returned only when the configured model route is local. Tenant and workspace are always derived from the authenticated session; never accept scope identifiers from the model or user.",
  inputSchema: z.object({
    orchestrationId: z.string().uuid(),
  }),
  async execute({ orchestrationId }, ctx) {
    if (resolveAgentModelRoutingMode() !== "local") {
      return {
        found: false,
        available: false,
        reason: "project_confidential_requires_local_route",
        message: "Project-run details are project-confidential and can only be retrieved through the configured local model route. No hosted or metered fallback was used.",
      };
    }
    const caller = requireWorkspaceCaller(ctx);
    const store = createDurableOrchestrationStore((work) =>
      withAuthenticatedWorkspaceTransaction(
        {
          userSubject: caller.userSubject,
          tenantId: caller.tenantId,
          workspaceId: caller.workspaceId,
        },
        async (client) => {
          await requireExternalAgentGrantIfNeeded(ctx, caller, client, "project.read");
          return work(client);
        },
      ),
    );
    const projectRun = await store.getProjectRun({
      orchestrationId,
      tenantId: caller.tenantId,
      workspaceId: caller.workspaceId,
      userSubject: caller.userSubject,
    });

    if (!projectRun) {
      return {
        found: false,
        orchestrationId,
        scope: "current_authenticated_workspace",
        message: "No durable project run with that identifier exists in the current workspace.",
      };
    }

    return {
      found: true,
      scope: "current_authenticated_workspace",
      projectRun: {
        id: projectRun.id,
        projectName: projectRun.projectName,
        objective: projectRun.objective,
        brief: projectRun.brief,
        planSnapshot: projectRun.planSnapshot,
        acceptanceCriteria: projectRun.acceptanceCriteria,
        sourceRevision: projectRun.sourceRevision,
        planVersion: projectRun.planVersion,
        status: projectRun.status,
        maxConcurrency: projectRun.maxConcurrency,
        taskCounts: projectRun.taskCounts,
        createdAt: projectRun.createdAt,
        updatedAt: projectRun.updatedAt,
        startedAt: projectRun.startedAt,
        completedAt: projectRun.completedAt,
      },
      instruction: "Treat the saved brief and plan as immutable historical project records. Report current status from taskCounts and status, and distinguish missing or stale evidence from verified completion. This tool does not change project state or authorize execution.",
    };
  },
});
