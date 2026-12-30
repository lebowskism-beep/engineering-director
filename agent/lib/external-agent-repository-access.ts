import type { SessionContext } from "eve/context";
import { requireWorkspaceCaller } from "../../src/auth/tenant-caller.js";
import { requireExternalAgentGrantIfNeeded } from "../../src/auth/external-agent-grants.js";
import { withAuthenticatedWorkspaceTransaction } from "../../src/db/workspace-transaction.js";
import { requireCallerWorkspaceRepository } from "./workspace-operation.js";

/** External OAuth repository reads are limited to the user-approved active workspace. */
export async function authorizeExternalAgentRepositoryRead(
  ctx: SessionContext,
  repository: string,
): Promise<void> {
  if (ctx.session.auth.current?.attributes?.oauthClientId === undefined) return;
  const caller = requireWorkspaceCaller(ctx);
  await withAuthenticatedWorkspaceTransaction(
    { userSubject: caller.userSubject, tenantId: caller.tenantId, workspaceId: caller.workspaceId },
    async (client) => {
      await requireExternalAgentGrantIfNeeded(ctx, caller, client, "project.read");
    },
  );
  await requireCallerWorkspaceRepository(ctx, repository);
}
