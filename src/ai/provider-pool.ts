export type ProviderPoolId = "nvidia-nim" | "gemini" | "groq" | "cloudflare";
export type AgentTaskTier = "reasoning" | "workhorse" | "compact" | "small";
export type DataClassification = "public" | "non-sensitive" | "sensitive";
export type ProviderAvailability = "ready" | "quota-exhausted" | "unavailable" | "disabled";

export interface ProviderPoolCandidate {
  provider: ProviderPoolId;
  modelId: string;
  availability: ProviderAvailability;
  /** Explicit opt-in required for providers with trial-only terms. */
  internalEvaluationOnly?: boolean;
  /** Gemini unpaid-tier requests may be used to improve Google products. */
  dataUseDisclosure?: "provider-product-improvement";
  supportsToolCalling?: boolean;
}

export interface ProviderPoolRequest {
  tier: AgentTaskTier;
  dataClassification: DataClassification;
  /** Must be derived from authenticated server-side identity, never client input. */
  isAuthorizedInternalOwner: boolean;
  /** True only while the application is single-owner and not serving external users. */
  singleOwnerInternalDeployment: boolean;
  requiresToolCalling?: boolean;
  candidates: readonly ProviderPoolCandidate[];
}

export interface ProviderPoolSelection {
  provider: ProviderPoolId;
  modelId: string;
  disclosure: string;
  fallbackIndex: number;
}

const ROUTE_ORDER: Readonly<Record<AgentTaskTier, readonly ProviderPoolId[]>> = {
  reasoning: ["nvidia-nim", "gemini", "groq", "cloudflare"],
  workhorse: ["gemini", "nvidia-nim", "groq", "cloudflare"],
  compact: ["groq", "cloudflare", "gemini", "nvidia-nim"],
  small: ["cloudflare", "groq", "gemini", "nvidia-nim"],
};

const PROVIDER_DISCLOSURES: Readonly<Record<ProviderPoolId, string>> = {
  "nvidia-nim": "NVIDIA NIM free developer endpoint: internal testing/evaluation only. Trial service; not production-authorized. Inputs and outputs may be recorded to improve NVIDIA products. Do not send confidential source code.",
  gemini: "Google Gemini API free tier: prompts and responses may be used to improve Google products. Do not route sensitive source code, credentials, or confidential data.",
  groq: "Groq free API plan: organization-level per-model limits apply. Bounded sessions only; no paid fallback.",
  cloudflare: "Cloudflare Workers AI free allocation: 10,000 Neurons/day, resets 00:00 UTC. Requests fail at the free allocation ceiling; paid overage is not enabled.",
};

/**
 * Deterministic policy router. It never silently changes providers: callers
 * must surface the returned provider and disclosure in the task event stream.
 * It only falls through when a candidate is explicitly unavailable or
 * quota-exhausted; disabled and missing providers are not assumed available.
 */
export function selectProviderPoolRoute(
  request: ProviderPoolRequest,
): ProviderPoolSelection {
  const ordered = ROUTE_ORDER[request.tier];
  for (let index = 0; index < ordered.length; index += 1) {
    const provider = ordered[index]!;
    const candidate = request.candidates.find((item) => item.provider === provider && item.availability === "ready" &&
      (!request.requiresToolCalling || item.supportsToolCalling === true) &&
      (!item.internalEvaluationOnly || (request.isAuthorizedInternalOwner && request.singleOwnerInternalDeployment)) &&
      (!((item.provider === "gemini" || item.provider === "nvidia-nim") && request.dataClassification === "sensitive")));
    if (!candidate) continue;
    return {
      provider,
      modelId: candidate.modelId,
      disclosure: PROVIDER_DISCLOSURES[provider],
      fallbackIndex: index,
    };
  }
  throw new Error(
    "No eligible free provider is available for this task tier and data classification. Work is preserved; no paid fallback or silent provider substitution is permitted.",
  );
}

export function getProviderPoolRouteOrder(tier: AgentTaskTier): readonly ProviderPoolId[] {
  return ROUTE_ORDER[tier];
}
