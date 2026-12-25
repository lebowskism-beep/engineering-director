import { createHash } from "node:crypto";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { FreeAgentModelId } from "./model-catalog.js";
import { markGroqQuotaReservation, reserveGroqQuota, type GroqQuotaReservation, type GroqQuotaReservationInput } from "./groq-quota-budget.js";

export interface GroqAgentModelEnvironment {
  GROQ_API_KEY?: string;
}

export interface GroqAgentModelSelection {
  readonly model: ReturnType<ReturnType<typeof createOpenAICompatible>>;
  readonly modelContextWindowTokens: number;
}

export const GROQ_AGENT_MODEL_ID = "openai/gpt-oss-120b" as const;
export const GROQ_AGENT_CONTEXT_WINDOW_TOKENS = 6_000;
export const GROQ_AGENT_MAX_OUTPUT_TOKENS = 1_024;
export type GroqQuotaReserver = (input: GroqQuotaReservationInput) => Promise<GroqQuotaReservation>;
export type GroqQuotaMarker = (requestKey: string, status: "submitted" | "response_received" | "ambiguous", providerRequestId?: string) => Promise<void>;

function processEnvironment(): GroqAgentModelEnvironment {
  return { GROQ_API_KEY: process.env.GROQ_API_KEY };
}

function createQuotaAwareFetch(
  expectedModelId: FreeAgentModelId,
  fetchImpl: typeof globalThis.fetch,
  reserve: GroqQuotaReserver,
  mark: GroqQuotaMarker,
  taskId: string,
): typeof globalThis.fetch {
  return async (input, init) => {
    if (typeof init?.body !== "string") {
      throw new Error("Groq quota checkpoint requires a serialized request body; inference is blocked.");
    }
    let payload: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(init.body);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("invalid body");
      payload = parsed as Record<string, unknown>;
    } catch {
      throw new Error("Groq quota checkpoint could not inspect the request; inference is blocked.");
    }
    const requestedOutput = payload.max_completion_tokens ?? payload.max_tokens;
    const outputTokens = typeof requestedOutput === "number" && Number.isFinite(requestedOutput)
      ? Math.min(Math.max(1, Math.floor(requestedOutput)), GROQ_AGENT_MAX_OUTPUT_TOKENS)
      : GROQ_AGENT_MAX_OUTPUT_TOKENS;
    if ("max_completion_tokens" in payload) payload.max_completion_tokens = outputTokens;
    else payload.max_tokens = outputTokens;
    const body = JSON.stringify(payload);
    // The character-based estimate deliberately over-reserves versus typical
    // BPE tokenization. It is a safety budget, not provider-reported usage.
    const estimatedTokens = Math.ceil(body.length / 2) + outputTokens;
    const modelId = payload.model;
    if (modelId !== expectedModelId) {
      throw new Error("Groq request model does not match the selected catalog entry; inference is blocked.");
    }
    const idempotencyKey = createHash("sha256").update(`${taskId}:${expectedModelId}:${body}`).digest("hex");
    const reservation = await reserve({ modelId: expectedModelId, estimatedTokens, idempotencyKey });
    await mark(reservation.requestKey, "submitted");
    const headers = new Headers(init.headers);
    headers.set("x-engineering-director-request-key", reservation.requestKey);
    try {
      const response = await fetchImpl(input, { ...init, headers, body, redirect: "error" });
      await mark(reservation.requestKey, "response_received", response.headers.get("x-request-id") ?? undefined);
      return response;
    } catch (error) {
      await mark(reservation.requestKey, "ambiguous");
      throw error;
    }
  };
}

/**
 * Creates one of the explicitly catalogued Groq free-plan models.
 * Every outbound request must first obtain a durable organization-wide
 * quota reservation. A missing DB/migration, exhausted budget, or uncertain
 * request body fails closed. No paid or alternate-provider fallback exists.
 */
export function createGroqAgentModelSelection(
  modelId: FreeAgentModelId,
  taskId: string,
  environment: GroqAgentModelEnvironment = processEnvironment(),
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
  reserve: GroqQuotaReserver = reserveGroqQuota,
  mark: GroqQuotaMarker = markGroqQuotaReservation,
): GroqAgentModelSelection {
  if (!taskId || taskId.length > 200) {
    throw new Error("Groq routing requires a stable durable workflow task-step ID for request idempotency.");
  }
  const apiKey = environment.GROQ_API_KEY?.trim();
  if (!apiKey || apiKey.length > 512 || /[\r\n]/.test(apiKey)) {
    throw new Error("Groq routing requires a valid server-side GROQ_API_KEY.");
  }
  const provider = createOpenAICompatible({
    name: "groq",
    baseURL: "https://api.groq.com/openai/v1",
    apiKey,
    includeUsage: true,
    fetch: createQuotaAwareFetch(modelId, fetchImpl, reserve, mark, taskId),
  });
  return {
    model: provider(modelId),
    modelContextWindowTokens: GROQ_AGENT_CONTEXT_WINDOW_TOKENS,
  };
}
