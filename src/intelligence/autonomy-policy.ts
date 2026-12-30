/**
 * Central, deterministic authorization policy for autonomous agent actions.
 * Intent classification is not authorization. This evaluates a scope-bound
 * grant supplied by the trusted application layer; it never infers grants.
 */
export type AutonomyAction =
  | "read_context" | "research" | "propose_plan"
  | "create_workspace_files" | "modify_workspace_files" | "run_tests"
  | "install_dependencies" | "publish_branch" | "create_pull_request" | "persist_project_plan"
  | "merge_pull_request" | "deploy_preview" | "deploy_production"
  | "spend_money" | "change_credentials" | "change_external_account" | "delete_data";

export type AuthorizationDecision =
  | { allowed: true; basis: "ambient_read" | "explicit_task_grant" | "separate_approval" }
  | { allowed: false; reason: "unknown_action" | "no_authorization" | "grant_expired" | "grant_scope_mismatch" | "separate_approval_required" };

export interface ExplicitTaskGrant {
  taskId: string;
  actions: readonly AutonomyAction[];
  resourceScope: string;
  expiresAt: number;
}

export interface AuthorizationContext {
  action: AutonomyAction;
  resourceScope: string;
  taskId?: string;
  now?: number;
  separateApprovalVerified?: boolean;
}

const AMBIENT_READ_ACTIONS = new Set<AutonomyAction>(["read_context", "research", "propose_plan"]);
const SEPARATE_APPROVAL_ACTIONS = new Set<AutonomyAction>([
  "publish_branch", "create_pull_request", "install_dependencies",
  "merge_pull_request", "deploy_preview", "deploy_production", "spend_money",
  "change_credentials", "change_external_account", "delete_data", "persist_project_plan",
]);

export function evaluateAutonomyAuthorization(
  context: AuthorizationContext,
  grant?: ExplicitTaskGrant | null,
): AuthorizationDecision {
  if (AMBIENT_READ_ACTIONS.has(context.action)) return { allowed: true, basis: "ambient_read" };

  if (SEPARATE_APPROVAL_ACTIONS.has(context.action) && context.separateApprovalVerified !== true) {
    return { allowed: false, reason: "separate_approval_required" };
  }
  if (!grant) return { allowed: false, reason: "no_authorization" };

  const now = context.now ?? Date.now();
  if (!Number.isFinite(grant.expiresAt) || grant.expiresAt <= now) {
    return { allowed: false, reason: "grant_expired" };
  }
  if (!context.taskId || grant.taskId !== context.taskId ||
      !context.resourceScope || grant.resourceScope !== context.resourceScope) {
    return { allowed: false, reason: "grant_scope_mismatch" };
  }
  if (!grant.actions.includes(context.action)) return { allowed: false, reason: "no_authorization" };

  return {
    allowed: true,
    basis: SEPARATE_APPROVAL_ACTIONS.has(context.action) ? "separate_approval" : "explicit_task_grant",
  };
}
