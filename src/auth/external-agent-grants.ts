import type { SessionContext } from "eve/context";
import type { WorkspaceCaller } from "./tenant-caller.js";
import {
  hasActiveExternalAgentGrant,
  type ExternalAgentCapability,
} from "../db/external-agent-grants.js";
import { withAuthenticatedWorkspaceTransaction } from "../db/workspace-transaction.js";

export class ExternalAgentGrantRequiredError extends Error {
  readonly code = "external_agent_grant_required";
  constructor() {
    super("This external OAuth client has not been granted the required Apprentice workspace capability.");
    this.name = "ExternalAgentGrantRequiredError";
  }
}

/** Enforces the separately user-approved grant for verified OAuth sessions. */
export async function requireExternalAgentGrantIfNeeded(
  ctx: SessionContext,
  caller: WorkspaceCaller,
  capability: ExternalAgentCapability,
): Promise<void> {
  const clientId = ctx.session.auth.current?.attributes?.oauthClientId;
  if (clientId === undefined) return;
  if (typeof clientId !== "string" || clientId.length < 1 || clientId.length > 255) {
    throw new ExternalAgentGrantRequiredError();
  }
  const granted = await withAuthenticatedWorkspaceTransaction({
    userSubject: caller.userSubject,
    tenantId: caller.tenantId,
    workspaceId: caller.workspaceId,
  }, (client) => hasActiveExternalAgentGrant(client, {
    tenantId: caller.tenantId,
    workspaceId: caller.workspaceId,
    actorSubject: caller.userSubject,
    oauthClientId: clientId,
    capability,
  }));
  if (!granted) throw new ExternalAgentGrantRequiredError();
}
