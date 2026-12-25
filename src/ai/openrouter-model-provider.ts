import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { DEFAULT_AGENT_MODEL, isFreeAgentModel, type FreeAgentModelId } from "./model-catalog.js";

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
// The free router currently serves models with context windows up to 200K.
// Use a conservative 32K working window so agent instructions, tools, memory,
// and a useful conversation can coexist without assuming every routed model
// exposes its maximum context size.
export const OPENROUTER_AGENT_CONTEXT_WINDOW_TOKENS = 32_000;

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
  selectedModelId: FreeAgentModelId = DEFAULT_AGENT_MODEL,
): OpenRouterAgentModelSelection {
  if (!isFreeAgentModel(selectedModelId)) throw new Error("Only reviewed free OpenRouter models may be selected.");
  const apiKey = environment.OPENROUTER_API_KEY?.trim();
  if (!apiKey || apiKey.length > 512 || /[\r\n]/.test(apiKey)) {
    throw new Error("OpenRouter routing requires a valid server-side OPENROUTER_API_KEY.");
  }

  const safeFetch: typeof globalThis.fetch = async (input, init) => {
    const response = await (fetchImpl ?? globalThis.fetch)(input, {
      ...init,
      redirect: "error",
    });
    if (response.status === 429) {
      // Capture only upstream quota metadata. Never log prompts, image data, or credentials.
      console.warn("[openrouter] free-model request rate-limited", {
        retryAfter: response.headers.get("retry-after"),
        rateLimit: response.headers.get("x-ratelimit-limit"),
        rateLimitRemaining: response.headers.get("x-ratelimit-remaining"),
        rateLimitReset: response.headers.get("x-ratelimit-reset"),
        requestId: response.headers.get("x-request-id") ??
          response.headers.get("x-openrouter-request-id"),
      });
    }
    return response;
  };

  const provider = createOpenAICompatible({
    name: "openrouter",
    baseURL: "https://openrouter.ai/api/v1",
    apiKey,
    includeUsage: true,
    fetch: safeFetch,
  });

  return {
    model: provider(selectedModelId),
    modelContextWindowTokens: OPENROUTER_AGENT_CONTEXT_WINDOW_TOKENS,
  };
}
