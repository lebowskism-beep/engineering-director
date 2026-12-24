import type { AgentMarketProfile, AgentMarketTask } from "./agent-market.js";
import { rankAgentFallbacks } from "./agent-market.js";

/**
 * Only specialists that actually exist in the Eve agent tree belong here.
 * These agents are analysis-only: neither has tools or repository write access.
 * Do not add a role here until its specialist implementation and execution
 * boundary have been verified.
 */
const SPECIALIST_PROFILES: AgentMarketProfile[] = [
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
];

function cloneProfile(profile: AgentMarketProfile): AgentMarketProfile {
  return {
    ...profile,
    roles: [...profile.roles],
    capabilities: [...profile.capabilities],
    capabilityProficiency: { ...profile.capabilityProficiency },
    billingClasses: [...profile.billingClasses],
    privacyClasses: [...profile.privacyClasses],
    roleExpertise: { ...profile.roleExpertise },
    successRateByRole: {},
    similarTasksCompletedByRole: {},
  };
}

/** Returns defensive copies so callers cannot mutate the internal registry. */
export function getRegisteredSpecialistProfiles(): AgentMarketProfile[] {
  return SPECIALIST_PROFILES.map(cloneProfile);
}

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
  const roleRegistered = SPECIALIST_PROFILES.some((profile) =>
    profile.roles.includes(task.role),
  );
  const eligibleIds = new Set(
    rankAgentFallbacks(task, SPECIALIST_PROFILES).map((ranked) => ranked.bid.agentId),
  );
  const eligible = SPECIALIST_PROFILES
    .filter((profile) => eligibleIds.has(profile.agentId))
    .map(cloneProfile);

  if (eligible.length > 0) {
    return { eligible, unsupportedRole: false, reason: "eligible" };
  }
  return {
    eligible: [],
    unsupportedRole: !roleRegistered,
    reason: roleRegistered ? "policy_no_match" : "role_not_registered",
  };
}
