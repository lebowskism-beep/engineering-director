import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { NEMOTRON_AGENT_MODEL_ID } from "./model-catalog.js";

export interface NemotronAgentModelEnvironment {
  OPENROUTER_API_KEY?: string;
}

export interface NemotronAgentModelSelection {
  readonly model: ReturnType<ReturnType<typeof createOpenAICompatible>>;
  readonly modelContextWindowTokens: number;
}

// The fixed :free model variant cannot route to a paid model. Do not add
// fallback models or remove the :free suffix without a separate cost review.
export const NEMOTRON_AGENT_CONTEXT_WINDOW_TOKENS = 32_000;

function processEnvironment(): NemotronAgentModelEnvironment {
  return { OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY };
}

/** Creates the fixed NVIDIA Nemotron free-variant route via OpenRouter. */
export function createNemotronAgentModelSelection(
  environment: NemotronAgentModelEnvironment = processEnvironment(),
  fetchImpl?: typeof globalThis.fetch,
): NemotronAgentModelSelection {
  const apiKey = environment.OPENROUTER_API_KEY?.trim();
  if (!apiKey || apiKey.length > 512 || /[\r\n]/.test(apiKey)) {
    throw new Error("Nemotron routing requires a valid server-side OPENROUTER_API_KEY.");
  }

  const safeFetch: typeof globalThis.fetch = (input, init) =>
    (fetchImpl ?? globalThis.fetch)(input, { ...init, redirect: "error" });

  const provider = createOpenAICompatible({
    name: "openrouter-nemotron-free",
    baseURL: "https://openrouter.ai/api/v1",
    apiKey,
    includeUsage: true,
    fetch: safeFetch,
  });

  return {
    model: provider(NEMOTRON_AGENT_MODEL_ID),
    modelContextWindowTokens: NEMOTRON_AGENT_CONTEXT_WINDOW_TOKENS,
  };
}
