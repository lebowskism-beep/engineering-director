import { describe, expect, it, vi } from "vitest";
import { createProviderQuotaFetch, parseProviderRemaining, parseProviderResetDuration, ProviderRateLimitError, type ProviderQuotaFetchOptions } from "./provider-quota-fetch.js";

type MockFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
type ReserveInput = Parameters<NonNullable<ProviderQuotaFetchOptions["reserve"]>>[0];

const policy = {
  providerId: "gemini" as const,
  modelId: "gemini-3.5-flash-lite",
  quotaScope: "model" as const,
  requestsPerMinute: 10,
  requestsPerDay: 500,
  tokensPerMinute: 100_000,
  dailyWindow: "america-los-angeles" as const,
};

describe("provider quota-aware fetch", () => {
  it("parses Groq duration-style reset headers", () => {
    expect(parseProviderResetDuration("2m59.56s")).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(parseProviderResetDuration("7.66s")).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(parseProviderResetDuration("invalid")).toBeUndefined();
    expect(parseProviderResetDuration("1d1s", 86_400)).toBeUndefined();
    expect(parseProviderRemaining("12")).toBe(12);
    expect(parseProviderRemaining("0")).toBe(0);
    expect(parseProviderRemaining("unknown")).toBeUndefined();
  });

  it("reserves and marks submitted before sending, then records provider response", async () => {
    const reserve = vi.fn(async (_input: ReserveInput) => ({
      requestKey: "00000000-0000-4000-8000-000000000001",
      idempotencyKey: "a".repeat(64),
      estimatedTokens: 2_000,
      estimatedNeurons: 0,
    }));
    const mark = vi.fn(async () => undefined);
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => new Response("unused")).mockResolvedValue(new Response("ok", {
      status: 200,
      headers: {
        "x-request-id": "provider-request-1",
        "x-ratelimit-reset-requests": "2m59.56s",
        "x-ratelimit-reset-tokens": "7.66s",
        "x-ratelimit-remaining-requests": "90",
        "x-ratelimit-remaining-tokens": "7000",
      },
    }));
    const fetch = createProviderQuotaFetch({
      policy,
      taskStepId: "task-step-00000001",
      expectedModelId: policy.modelId,
      maxOutputTokens: 1_024,
      reserve,
      mark,
      fetchImpl,
    });
    const response = await fetch("https://example.invalid/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: policy.modelId, messages: [{ role: "user", content: "hi" }], max_tokens: 50 }),
    });
    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe("ok");
    expect(reserve).toHaveBeenCalledOnce();
    expect(reserve.mock.calls[0]?.[0].policy).toEqual(policy);
    expect(reserve.mock.calls[0]?.[0].estimatedTokens).toBeGreaterThan(50);
    expect(reserve.mock.calls[0]?.[0].idempotencyKey).toMatch(/^[a-f0-9]{64}$/);
    expect(reserve.mock.invocationCallOrder[0]).toBeLessThan(fetchImpl.mock.invocationCallOrder[0]!);
    expect(mark).toHaveBeenNthCalledWith(1, "00000000-0000-4000-8000-000000000001", "submitted");
    expect(mark).toHaveBeenNthCalledWith(
      2,
      "00000000-0000-4000-8000-000000000001",
      "response_received",
      expect.objectContaining({
        providerRequestId: "provider-request-1",
        requestsResetAt: expect.any(String),
        tokensResetAt: expect.any(String),
        remainingRequests: 90,
        remainingTokens: 7000,
      }),
    );
  });


  it("surfaces Retry-After cooldown on HTTP 429 without marking the request ambiguous", async () => {
    const reserve = vi.fn(async (_input: ReserveInput) => ({
      requestKey: "00000000-0000-4000-8000-000000000009",
      idempotencyKey: "d".repeat(64),
      estimatedTokens: 100,
      estimatedNeurons: 0,
    }));
    const mark = vi.fn(async () => undefined);
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
      new Response("rate limited", { status: 429, headers: { "retry-after": "60" } }));
    const fetch = createProviderQuotaFetch({
      policy, taskStepId: "task-step-00000009", expectedModelId: policy.modelId,
      maxOutputTokens: 1_024, reserve, mark, fetchImpl,
    });
    let caught: unknown;
    try {
      await fetch("https://example.invalid/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: policy.modelId, messages: [{ role: "user", content: "hi" }] }),
      });
    } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(ProviderRateLimitError);
    expect((caught as ProviderRateLimitError).cooldownUntil).toBeDefined();
    expect(mark).toHaveBeenNthCalledWith(1, "00000000-0000-4000-8000-000000000009", "submitted");
    expect(mark).toHaveBeenNthCalledWith(2, "00000000-0000-4000-8000-000000000009", "response_received", expect.any(Object));
    expect(mark).not.toHaveBeenCalledWith("00000000-0000-4000-8000-000000000009", "ambiguous");
  });

  it("marks a network timeout ambiguous and never performs an automatic retry", async () => {
    const reserve = vi.fn(async (_input: ReserveInput) => ({
      requestKey: "00000000-0000-4000-8000-000000000002",
      idempotencyKey: "b".repeat(64),
      estimatedTokens: 100,
      estimatedNeurons: 0,
    }));
    const mark = vi.fn(async () => undefined);
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => { throw new Error("socket timeout"); });
    const fetch = createProviderQuotaFetch({
      policy,
      taskStepId: "task-step-00000002",
      expectedModelId: policy.modelId,
      maxOutputTokens: 1_024,
      reserve,
      mark,
      fetchImpl,
    });
    await expect(fetch("https://example.invalid/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: policy.modelId, messages: [{ role: "user", content: "hi" }] }),
    })).rejects.toThrow("socket timeout");
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(mark).toHaveBeenLastCalledWith("00000000-0000-4000-8000-000000000002", "ambiguous");
  });

  it("marks a mid-stream interruption ambiguous and keeps the reservation charged", async () => {
    const reserve = vi.fn(async (_input: ReserveInput) => ({
      requestKey: "00000000-0000-4000-8000-000000000003",
      idempotencyKey: "c".repeat(64),
      estimatedTokens: 100,
      estimatedNeurons: 0,
    }));
    const mark = vi.fn(async () => undefined);
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: partial"));
        controller.error(new Error("stream interrupted"));
      },
    }), { status: 200 }));
    const fetch = createProviderQuotaFetch({
      policy,
      taskStepId: "task-step-00000005",
      expectedModelId: policy.modelId,
      maxOutputTokens: 1_024,
      reserve,
      mark,
      fetchImpl,
    });
    const response = await fetch("https://example.invalid/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: policy.modelId, messages: [{ role: "user", content: "hi" }] }),
    });
    await expect(response.text()).rejects.toThrow("stream interrupted");
    expect(mark).toHaveBeenNthCalledWith(1, "00000000-0000-4000-8000-000000000003", "submitted");
    expect(mark).toHaveBeenLastCalledWith(
      "00000000-0000-4000-8000-000000000003",
      "ambiguous",
      expect.objectContaining({ providerRequestId: undefined }),
    );
  });

  it("does not call a provider when quota reservation fails", async () => {
    const reserve = vi.fn(async (_input: ReserveInput) => { throw new Error("quota exhausted"); });
    const mark = vi.fn(async () => undefined);
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => new Response("unused"));
    const fetch = createProviderQuotaFetch({
      policy,
      taskStepId: "task-step-00000003",
      expectedModelId: policy.modelId,
      maxOutputTokens: 1_024,
      reserve,
      mark,
      fetchImpl,
    });
    await expect(fetch("https://example.invalid/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: policy.modelId, messages: [{ role: "user", content: "hi" }] }),
    })).rejects.toThrow("quota exhausted");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(mark).not.toHaveBeenCalled();
  });

  it("blocks model substitution and invalid request bodies before quota reservation", async () => {
    const reserve = vi.fn();
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => new Response("unused"));
    const fetch = createProviderQuotaFetch({
      policy,
      taskStepId: "task-step-00000004",
      expectedModelId: policy.modelId,
      maxOutputTokens: 1_024,
      reserve,
      fetchImpl,
    });
    await expect(fetch("https://example.invalid/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: "other/model", messages: [] }),
    })).rejects.toThrow("does not match");
    expect(reserve).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("blocks image and tool requests that exceed the selected model capabilities before reserving quota", async () => {
    const reserve = vi.fn();
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => new Response("unused"));
    const textOnly = createProviderQuotaFetch({
      policy, taskStepId: "task-step-vision-0001", expectedModelId: policy.modelId,
      maxOutputTokens: 1_024,
      capabilities: {
        contextWindowTokens: 8_192, maxOutputTokens: 512, reasoning: false,
        toolCalling: false, vision: false, parallelToolCalling: false,
        maxImagesPerRequest: 0, sourceUrl: "https://example.invalid/model", verifiedAt: "2026-12-30",
      },
      reserve, fetchImpl,
    });
    await expect(textOnly("https://example.invalid/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: policy.modelId, messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AA==" } }] }] }),
    })).rejects.toThrow("text-only");
    await expect(textOnly("https://example.invalid/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: policy.modelId, messages: [{ role: "user", content: "hi" }], tools: [{ type: "function", function: { name: "lookup" } }] }),
    })).rejects.toThrow("does not support it");
    expect(reserve).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("enforces the per-request image ceiling and clamps output to model capability metadata", async () => {
    const reserve = vi.fn(async (_input: ReserveInput) => ({
      requestKey: "00000000-0000-4000-8000-000000000021",
      idempotencyKey: "e".repeat(64), estimatedTokens: 100, estimatedNeurons: 0,
    }));
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const body = JSON.parse(String(init?.body)) as { max_tokens?: number };
      expect(body.max_tokens).toBe(256);
      return new Response("ok");
    });
    const guarded = createProviderQuotaFetch({
      policy, taskStepId: "task-step-vision-0002", expectedModelId: policy.modelId,
      maxOutputTokens: 1_024,
      capabilities: {
        contextWindowTokens: 8_192, maxOutputTokens: 256, reasoning: true,
        toolCalling: true, vision: true, parallelToolCalling: true,
        maxImagesPerRequest: 2, sourceUrl: "https://example.invalid/model", verifiedAt: "2026-12-30",
      },
      reserve, mark: vi.fn(async () => undefined), fetchImpl,
    });
    await expect(guarded("https://example.invalid/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: policy.modelId, messages: [{ role: "user", content: [
        { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } },
        { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } },
        { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } },
      ] }] }),
    })).rejects.toThrow("model limit is 2");
    expect(reserve).not.toHaveBeenCalled();
    await guarded("https://example.invalid/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model: policy.modelId, messages: [{ role: "user", content: "hi" }], max_tokens: 900 }),
    });
    expect(reserve).toHaveBeenCalledOnce();
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});
