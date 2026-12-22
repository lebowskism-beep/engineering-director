export const ACTION_CATEGORIES = [
  "read", "plan", "edit", "test", "git_commit",
  "production_deploy", "destructive", "database_migration",
  "external_spend", "sensitive_data_export", "credential_change",
] as const;

export type ActionCategory = (typeof ACTION_CATEGORIES)[number];
export type PolicyDecision = "allow" | "approval_required" | "blocked";

export interface ActionRequest {
  category: ActionCategory;
  target: string;
  touchesProduction?: boolean;
  irreversible?: boolean;
  recoveryPlanVerified?: boolean;
  estimatedCostUsd?: number;
}

export interface ActionPolicyResult {
  decision: PolicyDecision;
  reasons: string[];
  requiresHumanApproval: boolean;
}

const APPROVAL_CATEGORIES = new Set<ActionCategory>([
  "production_deploy", "destructive", "database_migration",
  "external_spend", "sensitive_data_export", "credential_change",
]);

function blocked(reason: string): ActionPolicyResult {
  return { decision: "blocked", reasons: [reason], requiresHumanApproval: true };
}

export function classifyAction(request: ActionRequest): ActionPolicyResult {
  if (!request.target.trim()) {
    return blocked("A non-empty action target is required.");
  }
  if (
    request.estimatedCostUsd !== undefined &&
    (!Number.isFinite(request.estimatedCostUsd) || request.estimatedCostUsd < 0)
  ) {
    return blocked("Estimated cost must be a finite, non-negative number.");
  }
  if (
    (request.irreversible || request.category === "destructive" ||
      request.category === "database_migration") &&
    request.recoveryPlanVerified !== true
  ) {
    return blocked("A verified recovery plan is required before irreversible or destructive work.");
  }

  const reasons: string[] = [];
  if (APPROVAL_CATEGORIES.has(request.category)) {
    reasons.push(`Action category "${request.category}" requires explicit human approval.`);
  }
  if (request.touchesProduction === true) {
    reasons.push("Any action affecting production requires explicit human approval.");
  }
  if (request.estimatedCostUsd !== undefined && request.estimatedCostUsd > 0) {
    reasons.push("Actions that incur external cost require explicit human approval.");
  }

  const requiresHumanApproval = reasons.length > 0;
  return {
    decision: requiresHumanApproval ? "approval_required" : "allow",
    reasons,
    requiresHumanApproval,
  };
}
