import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { getAgentModelCapabilities, type GroqAgentModelId } from "./model-catalog.js";
import { createProviderQuotaFetch } from "./provider-quota-fetch.js";
import type { ProviderQuotaResponseMetadata } from "./provider-quota-ledger.js";
import { markGroqQuotaReservation, reserveGroqQuota, type GroqQuotaReservation, type GroqQuotaReservationInput } from "./groq-quota-budget.js";

export interface GroqAgentModelEnvironment {
  GROQ_API_KEY?: string;
  GROQ_FREE_PLAN_CONFIRMED?: string;
}

export interface GroqAgentModelSelection {
  readonly model: ReturnType<ReturnType<typeof createOpenAICompatible>>;
  readonly modelContextWindowTokens: number;
  readonly reasoningEffort: "none" | "low" | "medium" | "high";
}

export type GroqAgentTaskTier = "reasoning" | "workhorse" | "compact" | "small";

function reasoningEffortFor(modelId: GroqAgentModelId, tier: GroqAgentTaskTier): "none" | "low" | "medium" | "high" {
  if (tier === "reasoning") return "high";
  if (tier === "workhorse") return "medium";
  // Qwen 3.8 accepts reasoning_effort=none; GPT-OSS requires low/medium/high.
  if (tier === "small" && modelId === "qwen/qwen3.8-27b") return "none";
  return "low";
}

export const GROQ_FALLBACK_MODEL_ID = "openai/gpt-oss-120b" as const;
export const GROQ_AGENT_CONTEXT_WINDOW_TOKENS = 131_072;
export const GROQ_AGENT_MAX_OUTPUT_TOKENS = 4_096;
export type GroqQuotaReserver = (input: GroqQuotaReservationInput) => Promise<GroqQuotaReservation>;
export type GroqQuotaMarker = (requestKey: string, status: "submitted" | "response_received" | "ambiguous", metadata?: ProviderQuotaResponseMetadata) => Promise<void>;

function processEnvironment(): GroqAgentModelEnvironment {
  return { GROQ_API_KEY: process.env.GROQ_API_KEY, GROQ_FREE_PLAN_CONFIRMED: process.env.GROQ_FREE_PLAN_CONFIRMED };
}

/**
 * Creates one of the explicitly catalogued Groq free-plan models.
 * Each request is checked against the independent per-model organization
 * limits and durably reserved before outbound network I/O.
 */
export function createGroqAgentModelSelection(
  modelId: GroqAgentModelId,
  taskId: string,
  environment: GroqAgentModelEnvironment = processEnvironment(),
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
  reserve: GroqQuotaReserver = reserveGroqQuota,
  mark: GroqQuotaMarker = markGroqQuotaReservation,
  tier: GroqAgentTaskTier = "workhorse",
): GroqAgentModelSelection {
  if (!taskId || taskId.length < 8 || taskId.length > 200) {
    throw new Error("Groq routing requires a stable durable workflow task-step ID for request idempotency.");
  }
  if (environment.GROQ_FREE_PLAN_CONFIRMED !== "true") throw new Error("Confirm the Groq organization is on the free plan before enabling this route; paid inference is prohibited.");
  const apiKey = environment.GROQ_API_KEY?.trim();
  if (!apiKey || apiKey.length > 512 || /[\r\n]/.test(apiKey)) {
    throw new Error("Groq routing requires a valid server-side GROQ_API_KEY.");
  }
  const policy = {
    providerId: "groq" as const,
    modelId,
    quotaScope: "model" as const,
    requestsPerMinute: 10,
    requestsPerDay: 100,
    tokensPerMinute: 8_000,
    tokensPerDay: 200_000,
    dailyWindow: "provider-header" as const,
  };
  const provider = createOpenAICompatible({
    name: "groq",
    baseURL: "https://api.groq.com/openai/v1",
    apiKey,
    includeUsage: true,
    fetch: createProviderQuotaFetch({
      policy,
      taskStepId: taskId,
      expectedModelId: modelId,
      maxOutputTokens: GROQ_AGENT_MAX_OUTPUT_TOKENS,
      capabilities: getAgentModelCapabilities(modelId) ?? undefined,
      reasoningEffort: reasoningEffortFor(modelId, tier),
      reasoningFormat: "hidden",
      fetchImpl,
      reserve: ({ idempotencyKey, estimatedTokens }) => reserve({ modelId, estimatedTokens: estimatedTokens ?? 0, idempotencyKey }),
      mark,
    }),
  });
  return {
    model: provider(modelId),
    modelContextWindowTokens: GROQ_AGENT_CONTEXT_WINDOW_TOKENS,
    reasoningEffort: reasoningEffortFor(modelId, tier),
  };
}
