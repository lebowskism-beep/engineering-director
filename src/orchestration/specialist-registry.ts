import type { AgentMarketProfile, AgentMarketTask } from "./agent-market.js";
import { rankAgentFallbacks } from "./agent-market.js";

/**
 * Only specialists that actually exist in the Eve agent tree belong here.
 * These agents are analysis-only: neither has tools or repository write access.
 * Do not add a role here until its specialist implementation and execution
 * boundary have been verified.
 */
export const REGISTERED_SPECIALIST_PROFILES: readonly AgentMarketProfile[] = [
  {
    agentId: "architect",
    roles: ["architect"],
    capabilities: ["text"],
    capabilityProficiency: { text: 0.9 },
    billingClasses: ["free-only"],
    privacyClasses: ["project-confidential"],
    roleExpertise: { architect: 0.9 },
    successRateByRole: {},
    similarTasksCompletedByRole: {},
    baselineCostUsd: 0,
    baselineDurationMs: 2_000,
    available: true,
  },
  {
    agentId: "qa-reviewer",
    roles: ["independent-reviewer"],
    capabilities: ["text"],
    capabilityProficiency: { text: 0.9 },
    billingClasses: ["free-only"],
    privacyClasses: ["project-confidential"],
    roleExpertise: { "independent-reviewer": 0.9 },
    successRateByRole: {},
    similarTasksCompletedByRole: {},
    baselineCostUsd: 0,
    baselineDurationMs: 2_000,
    available: true,
  },
] as const;

export interface SpecialistResolution {
  eligible: AgentMarketProfile[];
  unsupportedRole: boolean;
  reason: "eligible" | "role_not_registered" | "policy_no_match";
}

/**
 * Resolve only known, locally eligible specialists. This is deliberately
 * conservative: it does not invent generic agents for missing roles, broaden
 * privacy classes, or relax free-only billing constraints.
 */
export function resolveRegisteredSpecialists(
  task: AgentMarketTask,
): SpecialistResolution {
  const roleRegistered = REGISTERED_SPECIALIST_PROFILES.some((profile) =>
    profile.roles.includes(task.role),
  );
  const eligible = rankAgentFallbacks(task, [...REGISTERED_SPECIALIST_PROFILES])
    .map((ranked) =>
      REGISTERED_SPECIALIST_PROFILES.find((profile) => profile.agentId === ranked.bid.agentId),
    )
    .filter((profile): profile is AgentMarketProfile => profile !== undefined);

  if (eligible.length > 0) {
    return { eligible, unsupportedRole: false, reason: "eligible" };
  }
  return {
    eligible: [],
    unsupportedRole: !roleRegistered,
    reason: roleRegistered ? "policy_no_match" : "role_not_registered",
  };
}
