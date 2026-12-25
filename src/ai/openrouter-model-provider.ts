import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { DEFAULT_AGENT_MODEL, isFreeAgentModel, type FreeAgentModelId } from "./model-catalog.js";

export interface OpenRouterAgentModelEnvironment {
  OPENROUTER_API_KEY?: string;
}

export interface OpenRouterAgentModelSelection {
  readonly model: ReturnType<ReturnType<typeof createOpenAICompatible>>;
  readonly modelContextWindowTokens: number;
}

export const OPENROUTER_AGENT_MODEL_ID = DEFAULT_AGENT_MODEL;
// The free-model router can select from models with different context windows.
// Keep a conservative shared budget so the selected model can accept the request.
export const OPENROUTER_AGENT_CONTEXT_WINDOW_TOKENS = 32_000;
export const OPENROUTER_NEMOTRON_CONTEXT_WINDOW_TOKENS = 128_000;

export interface OpenRouterFreeQuota {
  used: number;
  limit: number;
  remaining: number;
  resetAt: string;
}

const localQuotaByKey = new Map<string, { day: string; remaining: number }>();
const localMinuteReservationsByKey = new Map<string, number[]>();
let reservationQueue: Promise<void> = Promise.resolve();
const blockedUntilByKey = new Map<string, number>();

function nextUtcResetAt(now = Date.now()): string {
  const date = new Date(now);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1)).toISOString();
}

export class OpenRouterFreeQuotaExceededError extends Error {
  readonly resetAt: string;

  constructor(resetAt: string) {
    super(`AutoDev has reached today's OpenRouter free-model request limit. Requests resume at ${resetAt}. No paid fallback is enabled.`);
    this.name = "OpenRouterFreeQuotaExceededError";
    this.resetAt = resetAt;
  }
}

export async function readOpenRouterFreeQuota(
  apiKey: string,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<OpenRouterFreeQuota> {
  const response = await fetchImpl("https://openrouter.ai/api/v1/key", {
    method: "GET",
    headers: { authorization: "Bearer " + apiKey },
    redirect: "error",
    cache: "no-store",
  });
  if (!response.ok) throw new Error("OpenRouter quota could not be checked.");
  const payload = await response.json() as {
    data?: { free_model_daily_requests?: { used?: unknown; limit?: unknown; remaining?: unknown } };
  };
  const quota = payload.data?.free_model_daily_requests;
  if (
    !quota ||
    !Number.isInteger(quota.used) ||
    !Number.isInteger(quota.limit) ||
    !Number.isInteger(quota.remaining) ||
    (quota.used as number) < 0 ||
    (quota.limit as number) < 0 ||
    (quota.remaining as number) < 0
  ) {
    throw new Error("OpenRouter did not return valid free-model quota details.");
  }
  return {
    used: quota.used as number,
    limit: quota.limit as number,
    remaining: quota.remaining as number,
    resetAt: nextUtcResetAt(),
  };
}

async function reserveFreeRequest(apiKey: string, fetchImpl: typeof globalThis.fetch): Promise<void> {
  let release!: () => void;
  const previous = reservationQueue;
  reservationQueue = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try {
    const day = new Date().toISOString().slice(0, 10);
    const quota = await readOpenRouterFreeQuota(apiKey, fetchImpl);
    const state = localQuotaByKey.get(apiKey);
    if (!state || state.day !== day) localQuotaByKey.set(apiKey, { day, remaining: quota.remaining });
    const current = localQuotaByKey.get(apiKey)!;
    const now = Date.now();
    const minuteReservations = localMinuteReservationsByKey.get(apiKey) ?? [];
    while (minuteReservations.length > 0 && minuteReservations[0]! <= now - 60_000) minuteReservations.shift();
    localMinuteReservationsByKey.set(apiKey, minuteReservations);
    if (minuteReservations.length >= 19) {
      throw new Error("AutoDev is pacing requests below OpenRouter's 20-per-minute free-model limit.");
    }
    const remaining = Math.min(current.remaining, quota.remaining);
    if (remaining <= 0) throw new OpenRouterFreeQuotaExceededError(quota.resetAt);
    current.remaining = remaining - 1;
    minuteReservations.push(now);
  } finally {
    release();
  }
}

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

  const upstreamFetch = fetchImpl ?? globalThis.fetch;
  const safeFetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const isInferenceRequest = url.startsWith("https://openrouter.ai/api/v1/chat/completions") &&
      (init?.method ?? "POST").toUpperCase() === "POST";
    if (isInferenceRequest) {
      const blockedUntil = blockedUntilByKey.get(apiKey) ?? 0;
      if (Date.now() < blockedUntil) {
        throw new Error(`OpenRouter free-model requests are paused until ${new Date(blockedUntil).toISOString()} UTC. No paid fallback is enabled.`);
      }
      try {
        await reserveFreeRequest(apiKey, upstreamFetch);
      } catch (error) {
        blockedUntilByKey.set(
          apiKey,
          error instanceof OpenRouterFreeQuotaExceededError
            ? Date.parse(error.resetAt)
            : Date.now() + 60_000,
        );
        throw error;
      }
    }

    let requestInit = init;
    if (selectedModelId === "nvidia/nemotron-3.5-lightning:free" && typeof init?.body === "string") {
      try {
        const body = JSON.parse(init.body) as Record<string, unknown>;
        if (body.model === selectedModelId) {
          if (typeof body.temperature !== "number") body.temperature = 1;
          if (typeof body.top_p !== "number") body.top_p = 0.95;
          requestInit = { ...init, body: JSON.stringify(body) };
        }
      } catch {
        // Leave non-JSON or future request formats untouched.
      }
    }

    const response = await upstreamFetch(input, { ...requestInit, redirect: "error" });
    if (response.status === 429) {
      const retryAfter = Number(response.headers.get("retry-after"));
      const resetHeader = response.headers.get("x-ratelimit-reset");
      const resetValue = resetHeader ? Number(resetHeader) : Number.NaN;
      const resetTime = Number.isFinite(resetValue) && resetValue > 1_000_000_000_000
        ? resetValue
        : resetHeader ? Date.parse(resetHeader) : Number.NaN;
      blockedUntilByKey.set(apiKey, Math.max(
        blockedUntilByKey.get(apiKey) ?? 0,
        Number.isFinite(resetTime) && resetTime > Date.now()
          ? resetTime
          : Date.now() + (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 60_000),
      ));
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
    modelContextWindowTokens: selectedModelId === "nvidia/nemotron-3.5-lightning:free"
      ? OPENROUTER_NEMOTRON_CONTEXT_WINDOW_TOKENS
      : OPENROUTER_AGENT_CONTEXT_WINDOW_TOKENS,
  };
}
