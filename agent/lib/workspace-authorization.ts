import { defineState } from "eve/context";
import {
  resolveWorkspaceBuildAuthorization,
  type WorkspaceBuildGrant,
} from "../../src/intelligence/workspace-build-authorization.js";
import type { AutonomyAction } from "../../src/intelligence/autonomy-policy.js";

const activeBuildGrant = defineState<WorkspaceBuildGrant | null>(
  "apprentice.workspace-build-authorization",
  () => null,
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function textFromContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .filter((part): part is Record<string, unknown> =>
      isRecord(part) && part.type === "text" && typeof part.text === "string"
    )
    .map((part) => part.text as string)
    .join("\n");
}

/** Extract only the latest user-authored message from the model input. */
function latestUserMessage(messages: readonly unknown[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!isRecord(message) || message.role !== "user") continue;
    return textFromContent(message.content).trim();
  }
  return "";
}

/**
 * Enforce build consent at the shared workspace mutation boundary. The grant
 * is held in Eve's per-session state, never supplied by model tool arguments.
 */
export function requireBuildAuthorization(
  ctx: {
    session: { id: string };
    messages: readonly unknown[];
  },
  actorId: string,
  resourceScope: string,
  action: AutonomyAction,
): void {
  const scope = resourceScope;
  const result = resolveWorkspaceBuildAuthorization({
    message: latestUserMessage(ctx.messages),
    sessionId: ctx.session.id,
    actorId,
    resourceScope: scope,
    action,
    existingGrant: activeBuildGrant.get(),
  });

  if (result.grant) {
    activeBuildGrant.update(() => result.grant);
  }
  if (!result.allowed) {
    throw new Error(
      "Workspace file changes require an explicit build request in the current conversation. " +
      "Discussing an idea, asking how something works, or mentioning software does not authorize file changes.",
    );
  }
}


/** Rebind a repository-scoped creation grant to the workspace it created. */
export function bindCreatedWorkspaceBuildGrant(
  repository: string,
  workspaceId: string,
  actorId: string,
): void {
  const grant = activeBuildGrant.get();
  if (!grant || grant.actorId !== actorId || grant.resourceScope !== `repository:${repository}` || grant.expiresAt <= Date.now()) return;
  activeBuildGrant.update(() => ({
    ...grant,
    resourceScope: `workspace:${workspaceId}`,
  }));
}
