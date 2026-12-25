import { describe, expect, it } from "vitest";
import {
  evaluateProjectPlanReviews,
  projectPlanReviewSchema,
  type ProjectPlanReview,
} from "./project-plan-review.js";

const readyReview: ProjectPlanReview = {
  summary: "The plan has bounded work and testable acceptance criteria.",
  acceptanceReady: true,
  findings: [],
};

describe("project plan review gate", () => {
  it("accepts two ready reviews without high-severity findings", () => {
    expect(evaluateProjectPlanReviews([readyReview, readyReview])).toEqual({
      ready: true,
      blockers: [],
      warnings: [],
    });
  });

  it("blocks when either reviewer rejects readiness", () => {
    const rejected = { ...readyReview, acceptanceReady: false };
    const decision = evaluateProjectPlanReviews([readyReview, rejected]);
    expect(decision.ready).toBe(false);
    expect(decision.blockers).toContain("QA Reviewer did not mark the plan acceptance-ready.");
  });

  it("blocks blocker and high findings even when the reviewer marks ready", () => {
    const review = {
      ...readyReview,
      findings: [{
        severity: "high" as const,
        title: "Missing rollback",
        detail: "The plan has no recoverable rollback step.",
        recommendation: "Add a verified rollback checkpoint.",
      }],
    };
    const decision = evaluateProjectPlanReviews([review, readyReview]);
    expect(decision.ready).toBe(false);
    expect(decision.blockers[0]).toContain("Architect: Missing rollback");
  });

  it("preserves medium and low findings as warnings", () => {
    const review = {
      ...readyReview,
      findings: [{
        severity: "medium" as const,
        title: "Test scope",
        detail: "One optional integration path is not described.",
        recommendation: "Document the optional test.",
      }],
    };
    const decision = evaluateProjectPlanReviews([review, readyReview]);
    expect(decision.ready).toBe(true);
    expect(decision.warnings).toHaveLength(1);
  });

  it("rejects malformed or unbounded review output", () => {
    expect(() => projectPlanReviewSchema.parse({
      ...readyReview,
      findings: Array.from({ length: 13 }, () => ({
        severity: "low",
        title: "Finding",
        detail: "Detail",
        recommendation: "Recommendation",
      })),
    })).toThrow();
  });

  it("requires both role results", () => {
    expect(evaluateProjectPlanReviews([readyReview]).ready).toBe(false);
  });
});
