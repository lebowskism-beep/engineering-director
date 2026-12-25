import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

export interface GroqAgentModelEnvironment {
  GROQ_API_KEY?: string;
}

export interface GroqAgentModelSelection {
  readonly model: ReturnType<ReturnType<typeof createOpenAICompatible>>;
  readonly modelContextWindowTokens: number;
}

export const GROQ_AGENT_MODEL_ID = "openai/gpt-oss-120b" as const;

// Stay below the published free-tier 8,000 tokens/minute ceiling so a
// near-full prompt still leaves room for a bounded response. Provider limits
// remain authoritative and can be lower for an individual organization.
export const GROQ_AGENT_CONTEXT_WINDOW_TOKENS = 6_000;

function processEnvironment(): GroqAgentModelEnvironment {
  return { GROQ_API_KEY: process.env.GROQ_API_KEY };
}

/**
 * Creates the fixed, free-tier Groq model route. The model ID and endpoint
 * are intentionally not user-controlled, and no paid provider fallback exists.
 */
export function createGroqAgentModelSelection(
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
    model: provider(GROQ_AGENT_MODEL_ID),
    modelContextWindowTokens: GROQ_AGENT_CONTEXT_WINDOW_TOKENS,
  };
}
