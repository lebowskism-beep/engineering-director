import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { probeOllamaModel } from "./local-model-runtime.js";

export interface LocalAgentModelEnvironment {
  ED_LOCAL_MODEL_PROVIDER?: string;
  ED_LOCAL_MODEL_BASE_URL?: string;
  ED_LOCAL_MODEL_ID?: string;
  ED_LOCAL_MODEL_CONTEXT_WINDOW_TOKENS?: string;
  ED_LOCAL_MODEL_API_KEY?: string;
}

export interface LocalAgentModelSelection {
  readonly model: ReturnType<ReturnType<typeof createOpenAICompatible>>;
  readonly modelContextWindowTokens: number;
}

function processEnvironment(): LocalAgentModelEnvironment {
  return {
    ED_LOCAL_MODEL_PROVIDER: process.env.ED_LOCAL_MODEL_PROVIDER,
    ED_LOCAL_MODEL_BASE_URL: process.env.ED_LOCAL_MODEL_BASE_URL,
    ED_LOCAL_MODEL_ID: process.env.ED_LOCAL_MODEL_ID,
    ED_LOCAL_MODEL_CONTEXT_WINDOW_TOKENS:
      process.env.ED_LOCAL_MODEL_CONTEXT_WINDOW_TOKENS,
    ED_LOCAL_MODEL_API_KEY: process.env.ED_LOCAL_MODEL_API_KEY,
  };
}

function resolveLocalModelBaseUrl(value: string | undefined): string {
  if (!value?.trim()) {
    throw new Error("Local model routing requires ED_LOCAL_MODEL_BASE_URL.");
  }

  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("ED_LOCAL_MODEL_BASE_URL must be a valid absolute URL.");
  }

  const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol === "http:" && !loopbackHosts.has(url.hostname)) ||
    !["", "/", "/v1", "/v1/"].includes(url.pathname)
  ) {
    throw new Error(
      "Local model URL must use HTTPS, or HTTP on loopback, with no credentials, query, fragment, or custom path.",
    );
  }

  return `${url.origin}/v1`;
}

/**
 * Build an Eve-compatible model backed by an operator-configured Ollama
 * OpenAI Chat Completions endpoint. Configuration is server-side only.
 */
export function createLocalAgentModelSelection(
  environment: LocalAgentModelEnvironment = processEnvironment(),
  fetchImpl?: typeof globalThis.fetch,
): LocalAgentModelSelection {
  if (environment.ED_LOCAL_MODEL_PROVIDER !== "ollama") {
    throw new Error(
      'Local model routing requires ED_LOCAL_MODEL_PROVIDER="ollama".',
    );
  }

  const modelId = environment.ED_LOCAL_MODEL_ID?.trim();
  if (!modelId || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(modelId)) {
    throw new Error("ED_LOCAL_MODEL_ID is missing or invalid.");
  }

  const rawContextWindow = environment.ED_LOCAL_MODEL_CONTEXT_WINDOW_TOKENS;
  if (!rawContextWindow || !/^\d+$/.test(rawContextWindow)) {
    throw new Error(
      "Local model routing requires ED_LOCAL_MODEL_CONTEXT_WINDOW_TOKENS to match the runtime's allocated context length.",
    );
  }
  const modelContextWindowTokens = Number(rawContextWindow);
  if (
    !Number.isSafeInteger(modelContextWindowTokens) ||
    modelContextWindowTokens < 1_024 ||
    modelContextWindowTokens > 2_000_000
  ) {
    throw new Error(
      "ED_LOCAL_MODEL_CONTEXT_WINDOW_TOKENS must be between 1024 and 2000000.",
    );
  }

  const safeFetch: typeof globalThis.fetch = (input, init) =>
    (fetchImpl ?? globalThis.fetch)(input, { ...init, redirect: "error" });

  const provider = createOpenAICompatible({
    name: "ollama",
    baseURL: resolveLocalModelBaseUrl(environment.ED_LOCAL_MODEL_BASE_URL),
    includeUsage: true,
    ...(environment.ED_LOCAL_MODEL_API_KEY?.trim()
      ? { apiKey: environment.ED_LOCAL_MODEL_API_KEY.trim() }
      : {}),
    fetch: safeFetch,
  });

  return {
    model: provider(modelId),
    modelContextWindowTokens,
  };
}

/**
 * Verify that the configured model exists and advertises tool support before
 * selecting it for an Eve turn. This check is intentionally fail-closed.
 */
export async function createVerifiedLocalAgentModelSelection(
  environment: LocalAgentModelEnvironment = processEnvironment(),
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<LocalAgentModelSelection> {
  const selection = createLocalAgentModelSelection(environment, fetchImpl);
  const baseUrl = new URL(environment.ED_LOCAL_MODEL_BASE_URL!).origin;
  const model = environment.ED_LOCAL_MODEL_ID!;
  const readiness = await probeOllamaModel({
    baseUrl,
    model,
    apiKey: environment.ED_LOCAL_MODEL_API_KEY,
    fetch: fetchImpl,
  });
  if (!readiness.ok) {
    throw new Error(`Local model preflight failed: ${readiness.message}`);
  }
  return selection;
}

export function isLocalModelRoutingEnabled(
  value: string | undefined = process.env.ENGINEERING_DIRECT_MODEL_ROUTING,
): boolean {
  return value === "local";
}
