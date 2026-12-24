import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

export interface OpenWeightAgentModelEnvironment {
  ED_OPEN_WEIGHT_MODEL_ENABLED?: string;
  ED_OPEN_WEIGHT_OPENROUTER_API_KEY?: string;
}

export interface OpenWeightAgentModelSelection {
  readonly model: ReturnType<ReturnType<typeof createOpenAICompatible>>;
  readonly modelContextWindowTokens: number;
}

export const OPEN_WEIGHT_AGENT_MODEL_ID = "qwen/qwen3.5-35b-a3b" as const;
// Deliberately conservative working context. The model's published maximum is larger.
export const OPEN_WEIGHT_AGENT_CONTEXT_WINDOW_TOKENS = 32_000;

function processEnvironment(): OpenWeightAgentModelEnvironment {
  return {
    ED_OPEN_WEIGHT_MODEL_ENABLED: process.env.ED_OPEN_WEIGHT_MODEL_ENABLED,
    ED_OPEN_WEIGHT_OPENROUTER_API_KEY: process.env.ED_OPEN_WEIGHT_OPENROUTER_API_KEY,
  };
}

/**
 * Creates a hosted open-weight Qwen route through OpenRouter.
 * This route is deliberately disabled unless an operator explicitly enables it.
 * It is metered and must use a dedicated provider API key with a spending limit
 * configured outside the application. No automatic fallback to another model
 * or the free-model OpenRouter credential is performed.
 */
export function createOpenWeightAgentModelSelection(
  environment: OpenWeightAgentModelEnvironment = processEnvironment(),
  fetchImpl?: typeof globalThis.fetch,
): OpenWeightAgentModelSelection {
  if (environment.ED_OPEN_WEIGHT_MODEL_ENABLED !== "true") {
    throw new Error("Hosted open-weight inference is disabled until explicitly enabled by an operator.");
  }

  const apiKey = environment.ED_OPEN_WEIGHT_OPENROUTER_API_KEY?.trim();
  if (!apiKey || apiKey.length > 512 || /[\\r\\n]/.test(apiKey)) {
    throw new Error("Hosted open-weight inference requires a valid server-side ED_OPEN_WEIGHT_OPENROUTER_API_KEY.");
  }

  const safeFetch: typeof globalThis.fetch = (input, init) =>
    (fetchImpl ?? globalThis.fetch)(input, { ...init, redirect: "error" });

  const provider = createOpenAICompatible({
    name: "openrouter-open-weight",
    baseURL: "https://openrouter.ai/api/v1",
    apiKey,
    includeUsage: true,
    fetch: safeFetch,
  });

  return {
    model: provider(OPEN_WEIGHT_AGENT_MODEL_ID),
    modelContextWindowTokens: OPEN_WEIGHT_AGENT_CONTEXT_WINDOW_TOKENS,
  };
}
