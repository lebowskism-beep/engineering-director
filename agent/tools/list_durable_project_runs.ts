import { defineTool } from "eve/tools";
import { z } from "zod";
import { requireWorkspaceCaller } from "../../src/auth/tenant-caller.js";
import { requireExternalAgentGrantIfNeeded } from "../../src/auth/external-agent-grants.js";
import { withAuthenticatedWorkspaceTransaction } from "../../src/db/workspace-transaction.js";
import { createDurableOrchestrationStore } from "../../src/orchestration/durable-orchestration-store.js";
import { resolveAgentModelRoutingMode } from "../lib/direct-models.js";

export default defineTool({
  description: "List recent durable project runs in the currently authenticated workspace, including their names, objectives, lifecycle status, and task counts. Use when the user asks what projects exist or which projects are underway before retrieving a specific run. Read-only and limited to 20 summaries. Project-confidential records are returned only when the configured model route is local. Tenant and workspace are derived exclusively from the authenticated session.",
  inputSchema: z.object({
    limit: z.number().int().min(1).max(20).default(10),
  }),
  async execute({ limit }, ctx) {
    if (resolveAgentModelRoutingMode() !== "local") {
      return {
        available: false,
        reason: "project_confidential_requires_local_route",
        message: "Project summaries are project-confidential and can only be retrieved through the configured local model route. No hosted or metered fallback was used.",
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
    const projects = await store.listProjectRuns({
      tenantId: caller.tenantId,
      workspaceId: caller.workspaceId,
      userSubject: caller.userSubject,
      limit,
    });
    return {
      available: true,
      scope: "current_authenticated_workspace",
      count: projects.length,
      projects,
      instruction: "Treat these as current workspace summaries, not proof of completion. Use get_durable_project_run for the immutable brief, plan, acceptance criteria, and detailed task counts. Do not infer completion from a project name or a successful-looking status without independent artifact and test evidence.",
    };
  },
});
