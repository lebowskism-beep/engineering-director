import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

export interface OpenRouterAgentModelEnvironment {
  OPENROUTER_API_KEY?: string;
}

export interface OpenRouterAgentModelSelection {
  readonly model: ReturnType<ReturnType<typeof createOpenAICompatible>>;
  readonly modelContextWindowTokens: number;
}

// OpenRouter selects an available free model for each request. Do not replace
// this with a paid model alias or silently fall back to a metered model.
export const OPENROUTER_AGENT_MODEL_ID = "openrouter/free" as const;
export const OPENROUTER_AGENT_CONTEXT_WINDOW_TOKENS = 6_000;

function processEnvironment(): OpenRouterAgentModelEnvironment {
  return { OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY };
}

/**
 * Creates the OpenRouter free-model route. Endpoint and router model are fixed,
 * credentials remain server-side, and redirects are rejected to prevent key
 * forwarding to another host.
 */
export function createOpenRouterAgentModelSelection(
  environment: OpenRouterAgentModelEnvironment = processEnvironment(),
  fetchImpl?: typeof globalThis.fetch,
): OpenRouterAgentModelSelection {
  const apiKey = environment.OPENROUTER_API_KEY?.trim();
  if (!apiKey || apiKey.length > 512 || /[\r\n]/.test(apiKey)) {
    throw new Error("OpenRouter routing requires a valid server-side OPENROUTER_API_KEY.");
  }

  const safeFetch: typeof globalThis.fetch = (input, init) =>
    (fetchImpl ?? globalThis.fetch)(input, { ...init, redirect: "error" });

  const provider = createOpenAICompatible({
    name: "openrouter",
    baseURL: "https://openrouter.ai/api/v1",
    apiKey,
    includeUsage: true,
    fetch: safeFetch,
  });

  return {
    model: provider(OPENROUTER_AGENT_MODEL_ID),
    modelContextWindowTokens: OPENROUTER_AGENT_CONTEXT_WINDOW_TOKENS,
  };
}
