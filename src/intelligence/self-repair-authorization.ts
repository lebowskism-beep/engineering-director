import { createHash } from "node:crypto";

export type SelfRepairAction = "modify_workspace_files";

export interface SelfRepairGrant {
  taskId: string;
  actorId: string;
  sessionId: string;
  resourceScope: string;
  actions: readonly SelfRepairAction[];
  expiresAt: number;
  reportSummary: string;
  /** Exact single workspace path authorized for this repair task. */
  targetPath?: string;
}

export interface SelfRepairAuthorizationResult {
  allowed: boolean;
  grant: SelfRepairGrant | null;
  reason: "authorized_reported_defect" | "not_a_concrete_defect_report";
}

const SELF_REPAIR_TTL_MS = 30 * 60 * 1_000;
const CANCELLATION = /\b(?:never mind|scratch that|just kidding|not really|don't fix|do not fix|don't change|do not change|not a bug|just curious|hypothetical)\b/i;
const DEFECT_SIGNAL = /\b(?:bug|broken|doesn't work|does not work|isn't working|is not working|not working|fails?|failing|crashes?|crashing|throws? an error|error|incorrect|wrong|regression|stuck|hangs?|freezes?|missing|disappears?|lost|fails? to)\b/i;
const SUBJECT_SIGNAL = /\b(?:you|your|apprentice|agent|assistant|chat|login|sign.?in|workspace|memory|history|tool|workflow|e2e|mobile|button|page|screen|response|session|file|build|test|feature|it|this)\b/i;

function taskId(input: {
  sessionId: string;
  actorId: string;
  resourceScope: string;
  report: string;
  userTurnCount: number;
}): string {
  return createHash("sha256")
    .update([
      input.sessionId,
      input.actorId,
      input.resourceScope,
      String(input.userTurnCount),
      input.report.trim().toLocaleLowerCase("en-US"),
    ].join("\0"))
    .digest("hex");
}

/**
 * Derives a narrow repair grant only from a concrete current user defect
 * report. It never accepts a model-supplied authorization flag or scope.
 */
export function resolveSelfRepairAuthorization(input: {
  report: string;
  sessionId: string;
  actorId: string;
  resourceScope: string;
  userTurnCount: number;
  now?: number;
}): SelfRepairAuthorizationResult {
  const report = input.report.trim();
  if (
    !report ||
    report.length > 4_000 ||
    CANCELLATION.test(report) ||
    !DEFECT_SIGNAL.test(report) ||
    !SUBJECT_SIGNAL.test(report)
  ) {
    return {
      allowed: false,
      grant: null,
      reason: "not_a_concrete_defect_report",
    };
  }

  const now = input.now ?? Date.now();
  return {
    allowed: true,
    reason: "authorized_reported_defect",
    grant: {
      taskId: taskId({ ...input, report }),
      actorId: input.actorId,
      sessionId: input.sessionId,
      resourceScope: input.resourceScope,
      actions: ["modify_workspace_files"],
      expiresAt: now + SELF_REPAIR_TTL_MS,
      reportSummary: report.slice(0, 500),
    },
  };
}
