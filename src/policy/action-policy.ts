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

export function classifyAction(request: ActionRequest): ActionPolicyResult {
  const reasons: string[] = [];
  if (
    (request.irreversible || request.category === "destructive" ||
      request.category === "database_migration") &&
    request.recoveryPlanVerified !== true
  ) {
    return {
      decision: "blocked",
      reasons: ["A verified recovery plan is required before irreversible or destructive work."],
      requiresHumanApproval: true,
    };
  }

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
