import type { SessionContext } from "eve/context";
import type { WorkspaceCaller } from "./tenant-caller.js";
import {
  hasActiveExternalAgentGrant,
  type ExternalAgentCapability,
} from "../db/external-agent-grants.js";
import type { DatabaseTransactionClient } from "../db/transaction.js";

export class ExternalAgentGrantRequiredError extends Error {
  readonly code = "external_agent_grant_required";
  constructor() {
    super("This external OAuth client has not been granted the required Apprentice workspace capability.");
    this.name = "ExternalAgentGrantRequiredError";
  }
}

/** Enforces user-approved permissions inside the same transaction as the protected operation. */
export async function requireExternalAgentGrantIfNeeded(
  ctx: SessionContext,
  caller: WorkspaceCaller,
  client: DatabaseTransactionClient,
  capability: ExternalAgentCapability,
): Promise<void> {
  const clientId = ctx.session.auth.current?.attributes?.oauthClientId;
  if (clientId === undefined) return;
  if (typeof clientId !== "string" || clientId.length < 1 || clientId.length > 255) {
    throw new ExternalAgentGrantRequiredError();
  }
  const granted = await hasActiveExternalAgentGrant(client, {
    tenantId: caller.tenantId,
    workspaceId: caller.workspaceId,
    actorSubject: caller.userSubject,
    oauthClientId: clientId,
    capability,
  });
  if (!granted) throw new ExternalAgentGrantRequiredError();
}
