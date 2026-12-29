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

/** Preserve the user-authored turn sequence; assistant and tool text cannot authorize work. */
function userMessageHistory(messages: readonly unknown[]): string[] {
  return messages
    .filter((message): message is Record<string, unknown> =>
      isRecord(message) && message.role === "user"
    )
    .map((message) => textFromContent(message.content).trim())
    .filter(Boolean);
}

/**
 * Enforce build consent at the shared workspace mutation boundary. The grant
 * is held in Eve's per-session state, never supplied by model tool arguments.
 */
export function requireBuildAuthorization(
  sessionId: string,
  messages: readonly unknown[],
  actorId: string,
  resourceScope: string,
  action: AutonomyAction,
): void {
  const userTurns = userMessageHistory(messages);
  const result = resolveWorkspaceBuildAuthorization({
    message: userTurns.at(-1) ?? "",
    userMessageHistory: userTurns,
    sessionId,
    actorId,
    resourceScope,
    action,
    existingGrant: activeBuildGrant.get(),
  });

  if (!result.allowed) {
    activeBuildGrant.update(() => null);
    throw new Error(
      "Workspace file changes require an explicit build request in the current conversation. " +
      "Discussing an idea, asking how something works, or mentioning software does not authorize file changes.",
    );
  }
  const grant = result.grant;
  if (grant) activeBuildGrant.update(() => grant);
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

/**
 * Revoke the active task grant after the requested artifact has been verified.
 * This function can only remove authority; it cannot create or widen a grant.
 */
export function completeBuildAuthorization(): { status: "revoked" | "no_active_build"; taskId?: string } {
  const grant = activeBuildGrant.get();
  activeBuildGrant.update(() => null);
  return grant
    ? { status: "revoked", taskId: grant.taskId }
    : { status: "no_active_build" };
}
