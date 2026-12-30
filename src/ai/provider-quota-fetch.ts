import { createHash } from "node:crypto";
import type { AgentModelCapabilities } from "./model-catalog.js";
import {
  reserveProviderQuota,
  updateProviderQuotaReservation,
  type ProviderQuotaPolicy,
  type ProviderQuotaReservation,
  type ProviderQuotaResponseMetadata,
} from "./provider-quota-ledger.js";

export class ProviderRateLimitError extends Error {
  readonly retryAfter: string | undefined;
  readonly cooldownUntil: string | undefined;

  constructor(retryAfter: string | null, now = Date.now()) {
    const retry = retryAfter?.trim();
    let resetAt: number | undefined;
    if (retry && /^\d+(?:\.\d+)?$/.test(retry)) resetAt = now + Number(retry) * 1_000;
    else if (retry) {
      const parsed = Date.parse(retry);
      if (Number.isFinite(parsed)) resetAt = parsed;
    }
    super("Provider rate limit reached; preserve the checkpoint and resume only after cooldown with a newly selected eligible model.");
    this.name = "ProviderRateLimitError";
    this.retryAfter = retry || undefined;
    this.cooldownUntil = resetAt !== undefined && resetAt > now ? new Date(resetAt).toISOString() : undefined;
  }
}

export interface ProviderQuotaFetchOptions {
  policy: ProviderQuotaPolicy;
  taskStepId: string;
  expectedModelId: string;
  maxOutputTokens: number;
  reasoningEffort?: "none" | "low" | "medium" | "high";
  reasoningFormat?: "parsed" | "hidden";
  capabilities?: AgentModelCapabilities;
  fetchImpl?: typeof globalThis.fetch;
  reserve?: (input: {
    policy: ProviderQuotaPolicy;
    idempotencyKey: string;
    estimatedTokens?: number;
    estimatedNeurons?: number;
  }) => Promise<ProviderQuotaReservation>;
  mark?: (requestKey: string, status: "submitted" | "response_received" | "ambiguous", metadata?: ProviderQuotaResponseMetadata) => Promise<void>;
  estimateNeurons?: (inputTokens: number, outputTokens: number) => number;
}

export function parseProviderResetDuration(value: string | null, maxSeconds = 86_400): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds >= 0 && seconds <= maxSeconds ? new Date(Date.now() + seconds * 1_000).toISOString() : undefined;
  }
  const match = /^(?:(\d+(?:\.\d+)?)d)?(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?$/.exec(trimmed);
  if (!match || !match.slice(1).some((part) => part !== undefined)) return undefined;
  const seconds = Number(match[1] ?? 0) * 86_400 +
    Number(match[2] ?? 0) * 3_600 +
    Number(match[3] ?? 0) * 60 +
    Number(match[4] ?? 0);
  return Number.isFinite(seconds) && seconds >= 0 && seconds <= maxSeconds
    ? new Date(Date.now() + seconds * 1_000).toISOString()
    : undefined;
}

export function parseProviderRemaining(value: string | null): number | undefined {
  if (!value || !/^\d+$/.test(value.trim())) return undefined;
  const remaining = Number(value.trim());
  return Number.isSafeInteger(remaining) && remaining >= 0 ? remaining : undefined;
}

function countImageInputs(value: unknown): number {
  if (Array.isArray(value)) return value.reduce<number>((total, item) => total + countImageInputs(item), 0);
  if (typeof value !== "object" || value === null) return 0;
  const record = value as Record<string, unknown>;
  if (record.type === "image" || record.type === "input_image" || record.type === "image_url" || "image_url" in record) return 1;
  return Object.values(record).reduce<number>((total, item) => total + countImageInputs(item), 0);
}

export function createProviderQuotaFetch(options: ProviderQuotaFetchOptions): typeof globalThis.fetch {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const reserve = options.reserve ?? reserveProviderQuota;
  const mark = options.mark ?? updateProviderQuotaReservation;
  if (!options.taskStepId || options.taskStepId.length < 8 || options.taskStepId.length > 200) {
    throw new Error("Provider routing requires a durable workflow task-step ID.");
  }
  if (!Number.isInteger(options.maxOutputTokens) || options.maxOutputTokens < 1 || options.maxOutputTokens > 16_384) {
    throw new Error("Provider output-token budget is invalid.");
  }

  return async (input, init) => {
    if (typeof init?.body !== "string") {
      throw new Error("Provider quota checkpoint cannot inspect the request body; inference is blocked.");
    }
    let payload: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(init.body);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("invalid body");
      payload = parsed as Record<string, unknown>;
    } catch {
      throw new Error("Provider quota checkpoint cannot parse the request; inference is blocked.");
    }
    if (payload.model !== options.expectedModelId) {
      throw new Error("Provider request model does not match its reviewed catalog entry; inference is blocked.");
    }
    if (options.capabilities) {
      const requestedTools = Array.isArray(payload.tools) ? payload.tools.length : 0;
      if (requestedTools > 0 && !options.capabilities.toolCalling) {
        throw new Error("Provider request requires tool calling, but the selected model does not support it.");
      }
      const imageCount = countImageInputs(payload.messages ?? payload.input ?? []);
      if (imageCount > 0 && !options.capabilities.vision) {
        throw new Error("Provider request contains images, but the selected model is text-only.");
      }
      if (imageCount > options.capabilities.maxImagesPerRequest) {
        throw new Error("Provider request contains " + imageCount + " images; model limit is " + options.capabilities.maxImagesPerRequest + ".");
      }
    }
    if (options.reasoningEffort && payload.reasoning_effort === undefined) payload.reasoning_effort = options.reasoningEffort;
    if (options.reasoningFormat && payload.reasoning_format === undefined) payload.reasoning_format = options.reasoningFormat;
    const requestedOutput = payload.max_completion_tokens ?? payload.max_tokens;
    const outputLimit = Math.min(options.maxOutputTokens, options.capabilities?.maxOutputTokens ?? options.maxOutputTokens);
    const outputTokens = typeof requestedOutput === "number" && Number.isFinite(requestedOutput)
      ? Math.min(Math.max(1, Math.floor(requestedOutput)), outputLimit)
      : outputLimit;
    if ("max_completion_tokens" in payload) payload.max_completion_tokens = outputTokens;
    else payload.max_tokens = outputTokens;
    const body = JSON.stringify(payload);
    // Conservative UTF-8 byte estimate. It intentionally over-reserves common
    // ASCII/code prompts and is safer for multi-byte text than JS char length.
    // Reservations remain charged when a request times out or a stream breaks.
    const inputTokens = Math.ceil(new TextEncoder().encode(body).length / 2);
    const estimatedTokens = inputTokens + outputTokens;
    const estimatedNeurons = options.estimateNeurons?.(inputTokens, outputTokens) ?? 0;
    const idempotencyKey = createHash("sha256")
      .update(`${options.taskStepId}:${options.policy.providerId}:${options.expectedModelId}:${body}`)
      .digest("hex");
    const reservation = await reserve({
      policy: options.policy,
      idempotencyKey,
      estimatedTokens,
      ...(estimatedNeurons > 0 ? { estimatedNeurons } : {}),
    });
    await mark(reservation.requestKey, "submitted");
    const headers = new Headers(init.headers);
    headers.set("x-engineering-director-request-key", reservation.requestKey);
    try {
      const response = await fetchImpl(input, { ...init, headers, body, redirect: "error" });
      const responseHeaders = new Headers(response.headers);
      responseHeaders.set("x-engineering-director-request-key", reservation.requestKey);
      const responseMetadata: ProviderQuotaResponseMetadata = {
        providerRequestId: response.headers.get("x-request-id") ?? response.headers.get("x-groq-request-id") ?? undefined,
        requestsResetAt: parseProviderResetDuration(response.headers.get("x-ratelimit-reset-requests"), 86_400),
        tokensResetAt: parseProviderResetDuration(response.headers.get("x-ratelimit-reset-tokens"), 60),
        remainingRequests: parseProviderRemaining(response.headers.get("x-ratelimit-remaining-requests")),
        remainingTokens: parseProviderRemaining(response.headers.get("x-ratelimit-remaining-tokens")),
      };
      if (response.status === 429) {
        await mark(reservation.requestKey, "response_received", responseMetadata);
        throw new ProviderRateLimitError(response.headers.get("retry-after"));
      }
      if (!response.body) {
        await mark(reservation.requestKey, "response_received", responseMetadata);
        return new Response(null, { status: response.status, statusText: response.statusText, headers: responseHeaders });
      }
      const reader = response.body.getReader();
      const bodyStream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const chunk = await reader.read();
            if (chunk.done) {
              await mark(reservation.requestKey, "response_received", responseMetadata);
              controller.close();
            } else {
              controller.enqueue(chunk.value);
            }
          } catch (error) {
            try { await mark(reservation.requestKey, "ambiguous", responseMetadata); } catch { /* reservation remains charged */ }
            controller.error(error);
          }
        },
        async cancel(reason) {
          try { await reader.cancel(reason); } finally {
            await mark(reservation.requestKey, "ambiguous", responseMetadata);
          }
        },
      });
      return new Response(bodyStream, {
        status: response.status,
        statusText: response.statusText,
        headers: responseHeaders,
      });
    } catch (error) {
      if (error instanceof ProviderRateLimitError) throw error;
      await mark(reservation.requestKey, "ambiguous");
      throw error;
    }
  };
}
