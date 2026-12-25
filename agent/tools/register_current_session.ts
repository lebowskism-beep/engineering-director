import { defineTool } from "eve/tools";
import { z } from "zod";
import { requireWorkspaceCaller } from "../../src/auth/tenant-caller.js";
import { registerAgentSession } from "../../src/db/agent-sessions.js";
import { withAuthenticatedWorkspaceTransaction } from "../../src/db/workspace-transaction.js";
import {
  classifyToolFailure,
  logSafeToolFailure,
} from "../../src/diagnostics/tool-failure.js";

export default defineTool({
  description:
    "Register the current Eve conversation against the verified tenant and selected workspace before using repository tools. This is idempotent and never accepts tenant, user, or session identifiers from model input.",
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    try {
      const caller = requireWorkspaceCaller(ctx);
      const session = await withAuthenticatedWorkspaceTransaction(
        {
          userSubject: caller.userSubject,
          tenantId: caller.tenantId,
          workspaceId: caller.workspaceId,
        },
        (client) =>
          registerAgentSession(client, {
            tenantId: caller.tenantId,
            workspaceId: caller.workspaceId,
            userSubject: caller.userSubject,
            eveSessionId: ctx.session.id,
            tenantPrincipalId: caller.principalId,
          }),
      );

      return {
        status: "registered",
        sessionRecordId: session.id,
        workspaceId: session.workspaceId,
        created: session.created,
      };
    } catch (error) {
      logSafeToolFailure(
        "register_current_session",
        classifyToolFailure("register_current_session", error),
      );
      throw error;
    }
  },
});
