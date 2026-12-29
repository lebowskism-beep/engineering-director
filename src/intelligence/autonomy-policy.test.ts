import { describe, expect, it } from "vitest";
import { evaluateAutonomyAuthorization, type ExplicitTaskGrant } from "./autonomy-policy.js";

const grant: ExplicitTaskGrant = {
  taskId: "task-website-17",
  actions: ["create_workspace_files", "modify_workspace_files", "run_tests"],
  resourceScope: "workspace-abc",
  expiresAt: 10_000,
};

describe("autonomy authorization policy", () => {
  it.each(["read_context", "research", "propose_plan"] as const)(
    "allows non-mutating %s without a task grant", (action) => {
      expect(evaluateAutonomyAuthorization({ action, resourceScope: "workspace-abc", now: 1_000 }))
        .toEqual({ allowed: true, basis: "ambient_read" });
    },
  );

  it("denies workspace mutation without an explicit grant", () => {
    expect(evaluateAutonomyAuthorization({
      action: "create_workspace_files", resourceScope: "workspace-abc", now: 1_000,
    })).toEqual({ allowed: false, reason: "no_authorization" });
  });

  it("allows only actions in the exact task and resource grant", () => {
    expect(evaluateAutonomyAuthorization({
      action: "create_workspace_files", resourceScope: "workspace-abc",
      taskId: "task-website-17", now: 1_000,
    }, grant)).toEqual({ allowed: true, basis: "explicit_task_grant" });
    expect(evaluateAutonomyAuthorization({
      action: "publish_branch", resourceScope: "workspace-abc",
      taskId: "task-website-17", now: 1_000,
    }, grant)).toEqual({ allowed: false, reason: "separate_approval_required" });
  });

  it("rejects a different task or resource", () => {
    expect(evaluateAutonomyAuthorization({
      action: "create_workspace_files", resourceScope: "another-workspace",
      taskId: "task-website-17", now: 1_000,
    }, grant)).toEqual({ allowed: false, reason: "grant_scope_mismatch" });
  });

  it("rejects expired grants", () => {
    expect(evaluateAutonomyAuthorization({
      action: "run_tests", resourceScope: "workspace-abc",
      taskId: "task-website-17", now: 10_000,
    }, grant)).toEqual({ allowed: false, reason: "grant_expired" });
  });

  it("requires separate verified approval for high-impact actions", () => {
    const deploymentGrant = { ...grant, actions: ["deploy_production"] as const };
    expect(evaluateAutonomyAuthorization({
      action: "deploy_production", resourceScope: "workspace-abc",
      taskId: "task-website-17", now: 1_000,
    }, deploymentGrant)).toEqual({ allowed: false, reason: "separate_approval_required" });
    expect(evaluateAutonomyAuthorization({
      action: "deploy_production", resourceScope: "workspace-abc",
      taskId: "task-website-17", now: 1_000, separateApprovalVerified: true,
    }, deploymentGrant)).toEqual({ allowed: true, basis: "separate_approval" });
  });


  it.each(["publish_branch", "create_pull_request", "install_dependencies"] as const)(
    "requires separate verified approval for %s even when a task grant includes it", (action) => {
      const actionGrant = { ...grant, actions: [action] as const };
      expect(evaluateAutonomyAuthorization({
        action, resourceScope: "workspace-abc", taskId: "task-website-17", now: 1_000,
      }, actionGrant)).toEqual({ allowed: false, reason: "separate_approval_required" });
      expect(evaluateAutonomyAuthorization({
        action, resourceScope: "workspace-abc", taskId: "task-website-17",
        now: 1_000, separateApprovalVerified: true,
      }, actionGrant)).toEqual({ allowed: true, basis: "separate_approval" });
    },
  );

  it("keeps spending, credentials, merges, and deletion independently gated", () => {
    for (const action of ["spend_money", "change_credentials", "merge_pull_request", "delete_data", "persist_project_plan"] as const) {
      expect(evaluateAutonomyAuthorization({
        action, resourceScope: "workspace-abc", taskId: "task-website-17", now: 1_000,
      }, { ...grant, actions: [action] })).toMatchObject({
        allowed: false, reason: "separate_approval_required",
      });
    }
  });
});
