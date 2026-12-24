import { z } from "zod";

export const projectPlanReviewSchema = z.object({
  summary: z.string().trim().min(1).max(1_200),
  acceptanceReady: z.boolean(),
  findings: z.array(z.object({
    severity: z.enum(["blocker", "high", "medium", "low"]),
    title: z.string().trim().min(1).max(160),
    detail: z.string().trim().min(1).max(1_000),
    recommendation: z.string().trim().min(1).max(500),
  })).max(12),
});

export type ProjectPlanReview = z.infer<typeof projectPlanReviewSchema>;

export interface ProjectPlanReviewDecision {
  ready: boolean;
  blockers: string[];
  warnings: string[];
}

/**
 * A plan is persisted only when both specialist roles explicitly accept it and
 * neither reports a blocker/high-severity finding. Medium/low findings remain
 * visible to the caller but do not silently block scheduling.
 */
export function evaluateProjectPlanReviews(
  reviews: readonly ProjectPlanReview[],
): ProjectPlanReviewDecision {
  const blockers: string[] = [];
  const warnings: string[] = [];

  if (reviews.length !== 2) {
    blockers.push("Both Architect and QA Reviewer results are required.");
  }

  for (const [index, review] of reviews.entries()) {
    const role = index === 0 ? "Architect" : "QA Reviewer";
    if (!review.acceptanceReady) {
      blockers.push(`${role} did not mark the plan acceptance-ready.`);
    }
    for (const finding of review.findings) {
      const message = `${role}: ${finding.title} - ${finding.recommendation}`;
      if (finding.severity === "blocker" || finding.severity === "high") {
        blockers.push(message);
      } else {
        warnings.push(message);
      }
    }
  }

  return { ready: blockers.length === 0, blockers, warnings };
}
