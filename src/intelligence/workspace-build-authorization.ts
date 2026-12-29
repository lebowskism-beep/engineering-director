import { createHash } from "node:crypto";
import { classifyTaskIntent } from "./task-intent.js";
import {
  evaluateAutonomyAuthorization,
  type AutonomyAction,
  type ExplicitTaskGrant,
} from "./autonomy-policy.js";

export interface WorkspaceBuildGrant extends ExplicitTaskGrant {
  actorId: string;
  resourceScope: string;
  requestSummary: string;
}

export interface WorkspaceBuildAuthorizationResult {
  grant: WorkspaceBuildGrant | null;
  allowed: boolean;
  reason: string;
}

const BUILD_ACTIONS: readonly AutonomyAction[] = [
  "create_workspace_files",
  "modify_workspace_files",
];

const GRANT_TTL_MS = 2 * 60 * 60 * 1_000;

const BUILD_CANCELLATION = /\b(?:just kidding|kidding|not really|scratch that|never mind|just curious|only curious|do not actually|don't actually|not yet|not now|don't (?:do it|start|build|create)|do not (?:do it|start|build|create)|hold off|wait for now)\b/i;

const CONTINUATION_DIRECTIVE =
  /^(?:continue|keep going|go on|proceed|continue building|keep building|finish it|complete it|do the next step|resume building)[.!?\s]*$/i;

function hasUninterruptedTaskHistory(
  userMessages: readonly string[],
  grant: WorkspaceBuildGrant,
): boolean {
  let requestIndex = -1;
  for (let index = userMessages.length - 1; index >= 0; index -= 1) {
    const candidate = userMessages[index]?.trim() ?? "";
    if (
      candidate === grant.requestSummary ||
      (grant.requestSummary.length === 500 && candidate.startsWith(grant.requestSummary))
    ) {
      requestIndex = index;
      break;
    }
  }
  if (requestIndex < 0 || requestIndex === userMessages.length - 1) return false;
  const followUps = userMessages.slice(requestIndex + 1);
  return followUps.length > 0 && followUps.every((entry) => CONTINUATION_DIRECTIVE.test(entry.trim()));
}

function resolveContextualBuildDeliverable(
  message: string,
  userMessageHistory: readonly string[],
): boolean {
  if (!/^(?:(?:(?:please|kindly)\s+)?(?:build|create|make|develop|implement)\s+(?:this|that|it)|(?:(?:can|could|would|will)\s+you\s+(?:(?:please|kindly)\s+)?(?:build|create|make|develop|implement)\s+(?:this|that|it))|(?:(?:let(?:'|’)s|let us|i want you to|i need you to|i(?:'|’)d like you to|i would like you to)\s+(?:build|create|make|develop|implement)\s+(?:this|that|it)))[.!?\s]*$/i.test(message.trim())) {
    return false;
  }
  const previousUserTurn = userMessageHistory.at(-2)?.trim() ?? "";
  if (!previousUserTurn) return false;
  const matches = [
    /\b(?:website|web site|web page|landing page)\b/i,
    /\b(?:web app|web application|browser app|saas)\b/i,
    /\b(?:mobile app|android app|ios app|iphone app|ipad app|phone app)\b/i,
    /\b(?:software|desktop app|desktop application|program|application|app)\b/i,
    /\b(?:library|sdk|package|module|api)\b/i,
  ].filter((pattern) => pattern.test(previousUserTurn));
  return matches.length === 1;
}

function taskIdFor(sessionId: string, actorId: string, resourceScope: string, request: string, requestOrdinal: number): string {
  return createHash("sha256")
    .update([sessionId, actorId, resourceScope, String(requestOrdinal), request.trim().toLocaleLowerCase("en-US")].join("\0"))
    .digest("hex");
}

/**
 * A build grant is created only from an explicit build request in the current
 * user turn. A narrow continuation directive may reuse an unexpired grant
 * for the same authenticated workspace. Conversation and research never
 * create or refresh a grant.
 */
export function resolveWorkspaceBuildAuthorization(input: {
  message: string;
  sessionId: string;
  actorId: string;
  resourceScope: string;
  action: AutonomyAction;
  existingGrant?: WorkspaceBuildGrant | null;
  userMessageHistory?: readonly string[];
  now?: number;
}): WorkspaceBuildAuthorizationResult {
  const now = input.now ?? Date.now();
  const message = input.message.trim();
  const userMessageHistory = input.userMessageHistory ?? [];
  const intent = classifyTaskIntent(message);
  const contextualBuild = resolveContextualBuildDeliverable(message, userMessageHistory);
  let grant: WorkspaceBuildGrant | null = null;

  if (!BUILD_CANCELLATION.test(message) && ((intent.mode === "build" && intent.explicitBuildRequest) || contextualBuild)) {
    grant = {
      taskId: taskIdFor(input.sessionId, input.actorId, input.resourceScope, message, userMessageHistory.length),
      actorId: input.actorId,
      actions: BUILD_ACTIONS,
      resourceScope: input.resourceScope,
      expiresAt: now + GRANT_TTL_MS,
      requestSummary: message.slice(0, 500),
    };
  } else if (
    CONTINUATION_DIRECTIVE.test(message) &&
    input.existingGrant &&
    hasUninterruptedTaskHistory(input.userMessageHistory ?? [], input.existingGrant) &&
    input.existingGrant.actorId === input.actorId &&
    input.existingGrant.resourceScope === input.resourceScope &&
    input.existingGrant.expiresAt > now
  ) {
    grant = { ...input.existingGrant, expiresAt: now + GRANT_TTL_MS };
  }

  if (!grant) {
    return {
      grant: null,
      allowed: false,
      reason: "A current explicit build request or an unexpired task continuation is required.",
    };
  }

  const decision = evaluateAutonomyAuthorization({
    action: input.action,
    resourceScope: input.resourceScope,
    taskId: grant.taskId,
    now,
  }, grant);

  return {
    grant,
    allowed: decision.allowed,
    reason: decision.allowed ? "authorized_explicit_build_task" : decision.reason,
  };
}
