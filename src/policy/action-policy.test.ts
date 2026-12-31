import { describe, expect, it } from "vitest";
import { classifyAction } from "./action-policy.js";

describe("classifyAction", () => {
  it("allows routine read-only inspection", () => {
    expect(classifyAction({ category: "read", target: "repo/tree" })).toEqual({
      decision: "allow", reasons: [], requiresHumanApproval: false,
    });
  });

  it("requires approval for production deployment", () => {
    const result = classifyAction({
      category: "production_deploy", target: "production", touchesProduction: true,
    });
    expect(result.decision).toBe("approval_required");
    expect(result.requiresHumanApproval).toBe(true);
  });

  it("blocks destructive work without verified recovery", () => {
    const result = classifyAction({
      category: "destructive", target: "database",
      irreversible: true, recoveryPlanVerified: false,
    });
    expect(result.decision).toBe("blocked");
  });

  it("requires approval for destructive work after recovery is verified", () => {
    const result = classifyAction({
      category: "destructive", target: "staging database",
      irreversible: true, recoveryPlanVerified: true,
    });
    expect(result.decision).toBe("approval_required");
  });

  it("requires approval for non-zero external spending", () => {
    const result = classifyAction({
      category: "test", target: "hosted test environment", estimatedCostUsd: 2,
    });
    expect(result.decision).toBe("approval_required");
  });

  it("blocks irreversible migrations when recovery status is omitted", () => {
    const result = classifyAction({
      category: "database_migration", target: "production schema", irreversible: true,
    });
    expect(result.decision).toBe("blocked");
  });

  it("blocks missing targets", () => {
    expect(classifyAction({ category: "read", target: " " }).decision).toBe("blocked");
  });

  it("blocks invalid cost estimates instead of silently allowing them", () => {
    expect(classifyAction({
      category: "test", target: "runner", estimatedCostUsd: Number.POSITIVE_INFINITY,
    }).decision).toBe("blocked");
  });
});
