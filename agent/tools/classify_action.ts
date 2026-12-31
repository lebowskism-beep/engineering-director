import { defineTool } from "eve/tools";
import { z } from "zod";
import { ACTION_CATEGORIES, classifyAction } from "../../src/policy/action-policy.js";

export default defineTool({
  description: "Classify a proposed engineering action against the deterministic safety policy. Use before consequential work.",
  inputSchema: z.object({
    category: z.enum(ACTION_CATEGORIES),
    target: z.string().min(1).max(500),
    touchesProduction: z.boolean().optional(),
    irreversible: z.boolean().optional(),
    recoveryPlanVerified: z.boolean().optional(),
    estimatedCostUsd: z.number().nonnegative().optional(),
  }),
  execute(input) { return classifyAction(input); },
});
