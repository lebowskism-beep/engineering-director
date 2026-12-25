import { createHash } from "node:crypto";
import {
  reserveProviderQuota,
  updateProviderQuotaReservation,
  type ProviderQuotaPolicy,
  type ProviderQuotaReservation,
} from "./provider-quota-ledger.js";

export interface ProviderQuotaFetchOptions {
  policy: ProviderQuotaPolicy;
  taskStepId: string;
  expectedModelId: string;
  maxOutputTokens: number;
  fetchImpl?: typeof globalThis.fetch;
  reserve?: (input: {
    policy: ProviderQuotaPolicy;
    idempotencyKey: string;
    estimatedTokens?: number;
    estimatedNeurons?: number;
  }) => Promise<ProviderQuotaReservation>;
  mark?: (requestKey: string, status: "submitted" | "response_received" | "ambiguous", providerRequestId?: string) => Promise<void>;
  estimateNeurons?: (inputTokens: number, outputTokens: number) => number;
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
    const requestedOutput = payload.max_completion_tokens ?? payload.max_tokens;
    const outputTokens = typeof requestedOutput === "number" && Number.isFinite(requestedOutput)
      ? Math.min(Math.max(1, Math.floor(requestedOutput)), options.maxOutputTokens)
      : options.maxOutputTokens;
    if ("max_completion_tokens" in payload) payload.max_completion_tokens = outputTokens;
    else payload.max_tokens = outputTokens;
    const body = JSON.stringify(payload);
    // Conservative character-based input estimate; reservations remain charged
    // when a request times out or its response stream is interrupted.
    const inputTokens = Math.ceil(body.length / 2);
    const estimatedTokens = inputTokens + outputTokens;
    const estimatedNeurons = options.estimateNeurons?.(inputTokens, outputTokens) ?? 0;
    const idempotencyKey = createHash("sha256")
      .update(`${options.taskStepId}:${options.policy.providerId}:${options.expectedModelId}:${body}`)
      .digest("hex");
    const reservation = await reserve({
      policy: options.policy,
      idempotencyKey,
      ...(estimatedTokens > 0 && options.policy.tokensPerMinute !== undefined ? { estimatedTokens } : {}),
      ...(estimatedTokens > 0 && options.policy.tokensPerDay !== undefined ? { estimatedTokens } : {}),
      ...(estimatedNeurons > 0 ? { estimatedNeurons } : {}),
    });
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
