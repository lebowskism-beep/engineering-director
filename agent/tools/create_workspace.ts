import { createHash } from "node:crypto";
import { defineTool } from "eve/tools";
import { z } from "zod";
import { requireTenantCaller } from "../../src/auth/tenant-caller.js";
import { createWorkspaceForUser } from "../../src/db/workspace-provisioning.js";
import { withAuthenticatedTenantTransaction } from "../../src/db/tenant-transaction.js";
import { parseRepositoryTarget } from "../../src/security/repository-target.js";
import { bindCreatedWorkspaceBuildGrant, requireBuildAuthorization } from "../lib/workspace-authorization.js";

export default defineTool({
  description:
    "Create a tenant-owned workspace for a GitHub repository. The current verified tenant user and Eve session supply the identity and idempotency scope; callers cannot choose another tenant or user.",
  inputSchema: z.object({
    repository: z.string().trim().min(1).max(2048),
  }),
  async execute(input, ctx) {
    const caller = requireTenantCaller(ctx);
    const target = parseRepositoryTarget(input.repository);
    requireBuildAuthorization(ctx.session.id, await ctx.messages(), `${caller.tenantId}:${caller.userSubject}`, `repository:${target.canonical}`, "create_workspace_files");
    const requestKey = `session-workspace-${createHash("sha256")
      .update(`${ctx.session.id}\0${target.canonical}`, "utf8")
      .digest("hex")}`;

    const workspace = await withAuthenticatedTenantTransaction(
      { userSubject: caller.userSubject, tenantId: caller.tenantId },
      (client) => createWorkspaceForUser(client, {
        tenantId: caller.tenantId,
        userSubject: caller.userSubject,
        requestKey,
        repository: target.canonical,
      }),
    );

    bindCreatedWorkspaceBuildGrant(target.canonical, workspace.workspaceId, `${caller.tenantId}:${caller.userSubject}`);

    return {
      status: workspace.status,
      tenantId: workspace.tenantId,
      workspaceId: workspace.workspaceId,
      repositoryUrl: workspace.repositoryUrl,
      created: workspace.created,
      nextStep:
        "On the next authenticated Eve request, this workspace is automatically selected if it is the only active workspace in the tenant. If several exist, the client must send x-engineering-director-workspace.",
    };
  },
});
