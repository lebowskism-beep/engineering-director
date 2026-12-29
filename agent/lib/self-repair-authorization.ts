import { defineState } from "eve/context";
import {
  resolveSelfRepairAuthorization,
  type SelfRepairGrant,
} from "../../src/intelligence/self-repair-authorization.js";

const activeSelfRepairGrant = defineState<SelfRepairGrant | null>(
  "apprentice.self-repair-authorization",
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

/** Only the authenticated conversation's user-authored turns can authorize repair. */
export function requireSelfRepairAuthorization(input: {
  sessionId: string;
  messages: readonly unknown[];
  actorId: string;
  resourceScope: string;
  action: "modify_workspace_files" | "run_tests";
}): SelfRepairGrant {
  const userTurns = input.messages
    .filter((message): message is Record<string, unknown> =>
      isRecord(message) && message.role === "user"
    )
    .map((message) => textFromContent(message.content).trim())
    .filter(Boolean);
  const report = userTurns.at(-1) ?? "";
  const result = resolveSelfRepairAuthorization({
    report,
    sessionId: input.sessionId,
    actorId: input.actorId,
    resourceScope: input.resourceScope,
    userTurnCount: userTurns.length,
  });
  const existing = activeSelfRepairGrant.get();
  if (
    result.allowed &&
    result.grant &&
    existing &&
    existing.taskId === result.grant.taskId &&
    existing.actorId === input.actorId &&
    existing.sessionId === input.sessionId &&
    existing.resourceScope === input.resourceScope
  ) {
    if (existing.expiresAt <= Date.now() || !existing.actions.includes(input.action)) {
      throw new Error("The reported-defect repair grant has expired or does not permit this action. A new defect report is required.");
    }
    return existing;
  }
  if (!result.allowed || !result.grant || !result.grant.actions.includes(input.action)) {
    activeSelfRepairGrant.update(() => null);
    throw new Error(
      "Self-repair requires a concrete current user report of a defect in Apprentice. " +
      "Ideas, hypotheticals, and general discussion do not authorize workspace changes.",
    );
  }
  activeSelfRepairGrant.update(() => result.grant);
  return result.grant;
}

/** Revokes repair authority; it cannot create or widen a grant. */
export function completeSelfRepairAuthorization(): { status: "revoked" | "no_active_repair" } {
  const grant = activeSelfRepairGrant.get();
  activeSelfRepairGrant.update(() => null);
  return grant ? { status: "revoked" } : { status: "no_active_repair" };
}
