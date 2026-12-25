import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { FreeAgentModelId } from "./model-catalog.js";

export interface GroqAgentModelEnvironment {
  GROQ_API_KEY?: string;
}

export interface GroqAgentModelSelection {
  readonly model: ReturnType<ReturnType<typeof createOpenAICompatible>>;
  readonly modelContextWindowTokens: number;
}

export const GROQ_AGENT_MODEL_ID = "openai/gpt-oss-120b" as const;
export const GROQ_AGENT_CONTEXT_WINDOW_TOKENS = 6_000;

function processEnvironment(): GroqAgentModelEnvironment {
  return { GROQ_API_KEY: process.env.GROQ_API_KEY };
}

/**
 * Creates one of the explicitly catalogued Groq free-plan models.
 * The model ID and endpoint are allowlisted; no paid or alternate-provider
 * fallback exists. Published free-plan quotas are displayed in the catalog.
 */
export function createGroqAgentModelSelection(
  modelId: FreeAgentModelId,
  environment: GroqAgentModelEnvironment = processEnvironment(),
  fetchImpl?: typeof globalThis.fetch,
): GroqAgentModelSelection {
  const apiKey = environment.GROQ_API_KEY?.trim();
  if (!apiKey || apiKey.length > 512 || /[\r\n]/.test(apiKey)) {
    throw new Error("Groq routing requires a valid server-side GROQ_API_KEY.");
  }
  const safeFetch: typeof globalThis.fetch = (input, init) =>
    (fetchImpl ?? globalThis.fetch)(input, { ...init, redirect: "error" });
  const provider = createOpenAICompatible({
    name: "groq",
    baseURL: "https://api.groq.com/openai/v1",
    apiKey,
    includeUsage: true,
    fetch: safeFetch,
  });
  return {
    model: provider(modelId),
    modelContextWindowTokens: GROQ_AGENT_CONTEXT_WINDOW_TOKENS,
  };
}
