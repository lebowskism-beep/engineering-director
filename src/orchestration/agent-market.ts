import type {
  BillingClass,
  PrivacyClass,
  RequiredCapability,
  SpecialistRole,
  TaskModelPolicy,
} from "./task-graph.js";

export interface AgentMarketTask {
  id: string;
  role: SpecialistRole;
  modelPolicy: TaskModelPolicy;
  budgetUsd: number;
  maxDurationMs: number;
}

export interface AgentMarketProfile {
  agentId: string;
  roles: SpecialistRole[];
  capabilities: RequiredCapability[];
  capabilityProficiency: Partial<Record<RequiredCapability, number>>;
  billingClasses: BillingClass[];
  privacyClasses: PrivacyClass[];
  roleExpertise: Partial<Record<SpecialistRole, number>>;
  /** Untrusted legacy fields. Ignored until populated from independently verified outcomes. */
  successRateByRole: Partial<Record<SpecialistRole, number>>;
  /** Untrusted legacy fields. Ignored until populated from independently verified outcomes. */
  similarTasksCompletedByRole: Partial<Record<SpecialistRole, number>>;
  baselineCostUsd: number;
  baselineDurationMs: number;
  available: boolean;
}

export interface AgentBid {
  agentId: string;
  estimatedCostUsd: number;
  estimatedDurationMs: number;
  confidence: number;
}

export interface ScoredAgentBid {
  bid: AgentBid;
  score: number;
  breakdown: {
    expertise: number;
    historicalPerformance: number;
    capabilityFit: number;
    calibratedConfidence: number;
    costEfficiency: number;
    speed: number;
  };
}

export interface AgentAuctionPolicy {
  timeoutMs?: number;
  maxCandidates?: number;
}

export interface AgentAuctionResult {
  winner: ScoredAgentBid | null;
  rankedBids: ScoredAgentBid[];
  selectionMethod: "auction" | "fallback" | "no-eligible-agent";
  timedOut: boolean;
  invitedAgentIds: string[];
  elapsedMs: number;
}

export type AgentBidCollector = (
  candidate: AgentMarketProfile,
  task: AgentMarketTask,
  signal: AbortSignal,
) => Promise<AgentBid | null>;

// Historical performance deliberately has zero weight until the product has an
// independent verifier and provenance-backed outcome ledger. Agent-supplied
// success rates or task counts must never bootstrap their own reputation.
const WEIGHTS = {
  expertise: 0.30,
  historicalPerformance: 0,
  capabilityFit: 0.25,
  calibratedConfidence: 0.20,
  costEfficiency: 0.15,
  speed: 0.10,
} as const;

const clamp01 = (value: number): number =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;

function validNonNegative(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

const VALID_ROLES = new Set<SpecialistRole>([
  "architect", "researcher", "developer", "refactoring-specialist", "debugger",
  "test-engineer", "security-engineer", "independent-reviewer", "release-engineer",
]);
const VALID_CAPABILITIES = new Set<RequiredCapability>([
  "text", "vision", "tools", "coding", "long-context",
]);

function validScoreMap<T extends string>(values: Partial<Record<T, number>>): boolean {
  return values !== null && typeof values === "object" && !Array.isArray(values) &&
    Object.values(values).every((value) =>
      value === undefined || (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1),
    );
}

function validCountMap<T extends string>(values: Partial<Record<T, number>>): boolean {
  return values !== null && typeof values === "object" && !Array.isArray(values) &&
    Object.values(values).every((value) =>
      value === undefined || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0),
    );
}

function isValidProfile(profile: AgentMarketProfile): boolean {
  if (
    typeof profile.agentId !== "string" || profile.agentId.trim().length === 0 ||
    profile.agentId.length > 200 || typeof profile.available !== "boolean" ||
    !Array.isArray(profile.roles) || profile.roles.length === 0 ||
    !profile.roles.every((role) => VALID_ROLES.has(role)) ||
    !Array.isArray(profile.capabilities) ||
    !profile.capabilities.every((capability) => VALID_CAPABILITIES.has(capability)) ||
    !Array.isArray(profile.billingClasses) ||
    !profile.billingClasses.every((value) => value === "free-only" || value === "paid-approved") ||
    !Array.isArray(profile.privacyClasses) ||
    !profile.privacyClasses.every((value) => ["public", "project-confidential", "sensitive"].includes(value)) ||
    !validScoreMap(profile.roleExpertise) ||
    !validScoreMap(profile.successRateByRole) ||
    !validScoreMap(profile.capabilityProficiency) ||
    !validCountMap(profile.similarTasksCompletedByRole) ||
    !validNonNegative(profile.baselineCostUsd) ||
    !Number.isFinite(profile.baselineDurationMs) || profile.baselineDurationMs <= 0
  ) return false;
  return true;
}

function isValidTask(task: AgentMarketTask): boolean {
  return typeof task.id === "string" && task.id.trim().length > 0 && task.id.length <= 200 &&
    VALID_ROLES.has(task.role) &&
    validNonNegative(task.budgetUsd) &&
    Number.isFinite(task.maxDurationMs) && task.maxDurationMs > 0 &&
    Array.isArray(task.modelPolicy?.requiredCapabilities) &&
    task.modelPolicy.requiredCapabilities.length > 0 &&
    task.modelPolicy.requiredCapabilities.every((capability) => VALID_CAPABILITIES.has(capability)) &&
    (task.modelPolicy.billingClass === "free-only" || task.modelPolicy.billingClass === "paid-approved") &&
    ["public", "project-confidential", "sensitive"].includes(task.modelPolicy.privacyClass) &&
    (task.modelPolicy.maxLatencyMs === undefined ||
      (Number.isFinite(task.modelPolicy.maxLatencyMs) && task.modelPolicy.maxLatencyMs > 0));
}

function isEligible(profile: AgentMarketProfile, task: AgentMarketTask): boolean {
  const policy = task.modelPolicy;
  return isValidProfile(profile) && profile.available &&
    profile.roles.includes(task.role) &&
    policy.requiredCapabilities.every((capability) => profile.capabilities.includes(capability)) &&
    profile.billingClasses.includes(policy.billingClass) &&
    profile.privacyClasses.includes(policy.privacyClass) &&
    profile.baselineCostUsd <= task.budgetUsd &&
    profile.baselineDurationMs <= task.maxDurationMs &&
    (policy.maxLatencyMs === undefined || profile.baselineDurationMs <= policy.maxLatencyMs);
}

function scoreBid(
  profile: AgentMarketProfile,
  task: AgentMarketTask,
  bid: AgentBid,
): ScoredAgentBid | null {
  if (
    bid.agentId !== profile.agentId ||
    !validNonNegative(bid.estimatedCostUsd) ||
    !Number.isFinite(bid.estimatedDurationMs) ||
    bid.estimatedDurationMs <= 0 ||
    !Number.isFinite(bid.confidence) ||
    bid.confidence < 0 ||
    bid.confidence > 1 ||
    bid.estimatedCostUsd > task.budgetUsd ||
    bid.estimatedDurationMs > task.maxDurationMs ||
    (task.modelPolicy.maxLatencyMs !== undefined &&
      bid.estimatedDurationMs > task.modelPolicy.maxLatencyMs)
  ) return null;

  const role = task.role;
  const expertise = clamp01(profile.roleExpertise[role] ?? 0);
  const historicalPerformance = 0;
  const rawProficiency = task.modelPolicy.requiredCapabilities.map((capability) =>
    clamp01(profile.capabilityProficiency[capability] ?? 0.5),
  );
  const capabilityFit = rawProficiency.length === 0
    ? 0
    : rawProficiency.reduce((sum, value) => sum + value, 0) / rawProficiency.length;
  const calibratedConfidence = clamp01(bid.confidence);
  const costEfficiency = task.budgetUsd === 0
    ? (bid.estimatedCostUsd === 0 ? 1 : 0)
    : clamp01(1 - bid.estimatedCostUsd / task.budgetUsd);
  const speed = clamp01(1 - bid.estimatedDurationMs / task.maxDurationMs);

  const breakdown = {
    expertise,
    historicalPerformance,
    capabilityFit,
    calibratedConfidence,
    costEfficiency,
    speed,
  };
  const score = Object.entries(WEIGHTS).reduce(
    (total, [key, weight]) => total + breakdown[key as keyof typeof breakdown] * weight,
    0,
  );
  return { bid: { ...bid }, score, breakdown };
}

function compareScores(a: ScoredAgentBid, b: ScoredAgentBid): number {
  return b.score - a.score ||
    a.bid.estimatedCostUsd - b.bid.estimatedCostUsd ||
    a.bid.estimatedDurationMs - b.bid.estimatedDurationMs ||
    a.bid.agentId.localeCompare(b.bid.agentId);
}

function fallbackBid(profile: AgentMarketProfile): AgentBid {
  return {
    agentId: profile.agentId,
    estimatedCostUsd: profile.baselineCostUsd,
    estimatedDurationMs: profile.baselineDurationMs,
    confidence: 0.5,
  };
}

function profilesWithUniqueIdentity(candidates: AgentMarketProfile[]): AgentMarketProfile[] {
  const identityCounts = new Map<string, number>();
  for (const candidate of candidates) {
    if (typeof candidate?.agentId !== "string") continue;
    identityCounts.set(candidate.agentId, (identityCounts.get(candidate.agentId) ?? 0) + 1);
  }
  return candidates.filter((candidate) =>
    typeof candidate?.agentId === "string" &&
    identityCounts.get(candidate.agentId) === 1
  );
}

export function rankAgentFallbacks(
  task: AgentMarketTask,
  candidates: AgentMarketProfile[],
): ScoredAgentBid[] {
  return profilesWithUniqueIdentity(candidates)
    .filter((candidate) => isEligible(candidate, task))
    .map((candidate) => scoreBid(candidate, task, fallbackBid(candidate)))
    .filter((bid): bid is ScoredAgentBid => bid !== null)
    .sort(compareScores);
}

export async function runAgentAuction(
  task: AgentMarketTask,
  candidates: AgentMarketProfile[],
  collectBid: AgentBidCollector,
  policy: AgentAuctionPolicy = {},
): Promise<AgentAuctionResult> {
  const startedAt = Date.now();
  const timeoutMs = policy.timeoutMs ?? 2_000;
  const maxCandidates = policy.maxCandidates ?? 5;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 5_000) {
    throw new Error("Agent auction timeout must be between 100 and 5000 milliseconds.");
  }
  if (!Number.isInteger(maxCandidates) || maxCandidates < 1 || maxCandidates > 5) {
    throw new Error("Agent auction candidate limit must be between 1 and 5.");
  }
  if (!isValidTask(task)) {
    throw new Error("Agent market task or model policy is invalid.");
  }

  const fallbacks = rankAgentFallbacks(task, candidates);
  const eligibleById = new Map(
    profilesWithUniqueIdentity(candidates)
      .filter((candidate) => isEligible(candidate, task))
      .map((candidate) => [candidate.agentId, candidate] as const),
  );
  const invited = fallbacks.slice(0, maxCandidates);
  if (invited.length === 0) {
    return {
      winner: null,
      rankedBids: [],
      selectionMethod: "no-eligible-agent",
      timedOut: false,
      invitedAgentIds: [],
      elapsedMs: Date.now() - startedAt,
    };
  }

  const controller = new AbortController();
  const validBids: ScoredAgentBid[] = [];
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const auction = Promise.allSettled(invited.map(async (ranked) => {
    const candidate = eligibleById.get(ranked.bid.agentId);
    if (!candidate) return;
    try {
      const bid = await collectBid(candidate, task, controller.signal);
      if (!bid || controller.signal.aborted) return;
      const scored = scoreBid(candidate, task, bid);
      if (scored) validBids.push(scored);
    } catch {
      // A failed bidder is isolated; other candidates still compete.
    }
  }));
  const deadline = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });

  try {
    const outcome = await Promise.race([auction.then(() => "complete" as const), deadline]);
    if (outcome === "timeout") {
      timedOut = true;
      controller.abort();
    }
  } finally {
    if (timer) clearTimeout(timer);
  }

  const rankedBids = validBids.sort(compareScores);
  const winner = rankedBids[0] ?? null;
  if (winner) {
    return {
      winner,
      rankedBids,
      selectionMethod: "auction",
      timedOut,
      invitedAgentIds: invited.map((entry) => entry.bid.agentId),
      elapsedMs: Date.now() - startedAt,
    };
  }

  const fallback = fallbacks[0] ?? null;
  return {
    winner: fallback,
    rankedBids: fallback ? [fallback] : [],
    selectionMethod: fallback ? "fallback" : "no-eligible-agent",
    timedOut,
    invitedAgentIds: invited.map((entry) => entry.bid.agentId),
    elapsedMs: Date.now() - startedAt,
  };
}
